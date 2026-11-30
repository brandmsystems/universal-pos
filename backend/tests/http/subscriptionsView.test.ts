import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { BUSINESS_TYPE_KEYS, defaultModulesFor } from '@universalpos/shared';
import { assertCheckedSet, ownerClient } from '../helpers/db.js';
import { signToken } from '../../src/modules/authentication/jwt.js';
import { planeGuard } from '../../src/middleware/security/planeGuards.js';
import { registerPlatformRoute } from '../../src/middleware/platformRoute.js';
import { resetRegistry } from '../../src/middleware/routeRegistry.js';
import { toErrorResponse } from '../../src/utils/errors/errors.js';
import { platformRoutes } from '../../src/routes/index.js';
import { platformHandlers } from '../../src/routes/handlers/platform.js';
import { isUnserved } from '../../src/routes/lookup.js';
import { seedPermissionCatalogue, seedPlatformAuthz } from '../../src/modules/authz/seed.js';

/**
 * Subscriptions and a business's detail, read from the control plane's own tables, and the retired-plan
 * rule on every way a subscription can be put on a plan. Every figure is compared with an independent query.
 */

const KEY = 'subscriptions-view-signing-key-long-enough';
let db: pg.Client;
let pool: pg.Pool;
let app: FastifyInstance;
const users = new Map<string, string>();
let planId: string;
let planKey: string;
let v1: string;
let v2: string;

const token = (role: string, id = users.get(role)!): string => {
  const now = Math.floor(Date.now() / 1000);
  return signToken({ sub: id, platform_role: role, iat: now, exp: now + 900 }, KEY);
};
interface Res { status: number; body: unknown }
async function call(method: 'GET' | 'POST' | 'PATCH', url: string, as: { role: string; id?: string } = { role: 'super_admin' }, payload?: Record<string, unknown>): Promise<Res> {
  const response = await app.inject({
    method, url: `/api/platform${url}`,
    headers: { authorization: `Bearer ${token(as.role, as.id)}`, ...(payload === undefined ? {} : { 'content-type': 'application/json', 'idempotency-key': `idem-${randomUUID()}` }) },
    ...(payload === undefined ? {} : { payload: payload as never }),
  });
  return { status: response.statusCode, body: response.json() };
}
async function newUser(role: string, label: string): Promise<string> {
  const roleId = (await db.query<{ id: string }>(`SELECT id FROM platform.platform_role WHERE key = $1`, [role])).rows[0]!.id;
  const id = randomUUID();
  await db.query(`INSERT INTO platform.platform_user (id, email, password_hash, full_name, platform_role_id) VALUES ($1, $2, 'argon2id$stub', $3, $4)`,
    [id, `${label}+${id}@platform.test`, label, roleId]);
  return id;
}
async function version(n: number, priceMinor: number): Promise<string> {
  const id = randomUUID();
  await db.query(`INSERT INTO platform.plan_version (id, plan_id, version, price_minor, currency, billing_period, published_at) VALUES ($1, $2, $3, $4, 'INR', 'monthly', now())`, [id, planId, n, priceMinor]);
  return id;
}
const provision = (as: { role: string; id?: string }, extra: Record<string, unknown> = {}): Promise<Res> => call('POST', '/tenants', as, {
  slug: `sv-${randomUUID().slice(0, 8)}`, name: 'Subscription Probe', currency: 'INR', timezone: 'Asia/Kolkata',
  ownerEmail: `sv-${randomUUID()}@o.test`, ownerName: 'Owner', firstBranchName: 'Main', planVersionId: v1, taxJurisdiction: 'IN', ...extra,
});
interface SubRow { subscriptionId: string; tenantId: string; status: string; planKey: string; planRetired: boolean; planVersion: number; priceMinor: number; currency: string; businessType: string; daysToPeriodEnd: number; periodEnd: string }

beforeAll(async () => {
  db = ownerClient();
  await db.connect();
  pool = new pg.Pool({ connectionString: process.env['DATABASE_URL_OWNER']!, max: 6 });
  await seedPermissionCatalogue(db);
  await seedPlatformAuthz(db);
  for (const [role, label] of [['super_admin', 'sv-admin'], ['sales', 'sv-sales'], ['read_only', 'sv-readonly']] as const) users.set(role, await newUser(role, label));
  planId = randomUUID();
  planKey = `svplan_${planId.slice(0, 8)}`;
  await db.query(`INSERT INTO platform.plan (id, key, name) VALUES ($1, $2, 'Subscriptions View Plan')`, [planId, planKey]);
  v1 = await version(1, 100_000);
  v2 = await version(2, 250_000);
  resetRegistry();
  app = Fastify();
  app.setErrorHandler(async (error, _request, reply) => {
    const { status, body } = toErrorResponse(error);
    await reply.code(status).send(body);
  });
  app.register(async (scope) => {
    scope.addHook('onRequest', planeGuard('platform', KEY));
    for (const route of platformRoutes(platformHandlers(KEY))) {
      if (isUnserved(route.handler)) continue;
      registerPlatformRoute(scope, { pool }, route);
    }
  }, { prefix: '/api/platform' });
  await app.ready();
});
afterAll(async () => { await app?.close(); await pool?.end(); await db?.end(); });

describe('GET /subscriptions', () => {
  it('lists a business\'s subscription with the plan it was sold on and the price snapshot, and agrees with the database', async () => {
    const made = await provision({ role: 'super_admin' });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const tenantId = (made.body as { tenantId: string }).tenantId;
    const rows = (await call('GET', `/subscriptions?plan=${planKey}&limit=200`)).body as SubRow[];
    const mine = rows.find((r) => r.tenantId === tenantId)!;
    expect(mine, 'the new subscription is listed').toBeDefined();
    const dbRow = (await db.query<{ status: string; price_minor: string; version: number }>(
      `SELECT s.status, pv.price_minor::text, pv.version FROM platform.subscription s JOIN platform.plan_version pv ON pv.id = s.plan_version_id WHERE s.tenant_id = $1`, [tenantId])).rows[0]!;
    expect(mine).toMatchObject({ status: dbRow.status, priceMinor: Number(dbRow.price_minor), planVersion: dbRow.version, planKey, currency: 'INR', planRetired: false });
    expect(mine.priceMinor).toBe(100_000);
    // A later, dearer version does not rewrite what this business was sold.
    await db.query(`UPDATE platform.plan_version SET price_minor = price_minor WHERE id = $1`, [v2]);
    const again = ((await call('GET', `/subscriptions?plan=${planKey}&limit=200`)).body as SubRow[]).find((r) => r.tenantId === tenantId)!;
    expect(again.priceMinor, 'still the price of the version it was sold on').toBe(100_000);
    expect(again.planVersion).toBe(1);
    expect(typeof again.daysToPeriodEnd).toBe('number');
  });

  it('filters by status, plan, business type and ending soon, each narrowing to what an independent query finds', async () => {
    const retail = await provision({ role: 'super_admin' }, { businessType: 'general_retail' });
    expect(retail.status).toBe(200);
    const all = (await call('GET', `/subscriptions?plan=${planKey}&limit=200`)).body as SubRow[];
    expect(all.length).toBeGreaterThanOrEqual(2);
    const byType = (await call('GET', `/subscriptions?plan=${planKey}&businessType=general_retail&limit=200`)).body as SubRow[];
    expect(byType.length).toBeGreaterThanOrEqual(1);
    expect(byType.every((r) => r.businessType === 'general_retail')).toBe(true);
    expect(byType.length).toBeLessThan(all.length);
    const trial = Number((await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.subscription s JOIN platform.plan_version pv ON pv.id = s.plan_version_id WHERE pv.plan_id = $1 AND s.status = 'trialing'`, [planId])).rows[0]!.n);
    const trialing = (await call('GET', `/subscriptions?plan=${planKey}&status=trialing&limit=200`)).body as SubRow[];
    expect(trialing.length).toBe(trial);
    expect(trialing.every((r) => r.status === 'trialing')).toBe(true);
    const soon = Number((await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM platform.subscription s JOIN platform.plan_version pv ON pv.id = s.plan_version_id
        WHERE pv.plan_id = $1 AND s.status IN ('trialing','active','past_due') AND s.current_period_end >= now() AND s.current_period_end < now() + interval '30 days'`, [planId])).rows[0]!.n);
    const ending = (await call('GET', `/subscriptions?plan=${planKey}&endingWithinDays=30&limit=200`)).body as SubRow[];
    expect(ending.length).toBe(soon);
    expect(ending.length, 'a 14-day trial ends within 30 days').toBeGreaterThan(0);
    const never = (await call('GET', `/subscriptions?plan=${planKey}&status=expired&limit=200`)).body as SubRow[];
    expect(never).toEqual([]);
  });

  it('shows a retired plan as retired, and still lists its subscriptions', async () => {
    const made = (await provision({ role: 'super_admin' })).body as { tenantId: string };
    await db.query(`UPDATE platform.plan SET status = 'retired' WHERE id = $1`, [planId]);
    try {
      const row = ((await call('GET', `/subscriptions?plan=${planKey}&limit=200`)).body as SubRow[]).find((r) => r.tenantId === made.tenantId)!;
      expect(row.planRetired).toBe(true);
      expect(row.status).not.toBe('cancelled');
    } finally {
      await db.query(`UPDATE platform.plan SET status = 'active' WHERE id = $1`, [planId]);
    }
  });

  it('refuses a malformed filter with the named 400', async () => {
    for (const query of ['?status=exploded', '?plan=Not%20A%20Key', '?businessType=spaceship', '?businessType=constructor', '?endingWithinDays=0', '?endingWithinDays=abc', '?endingWithinDays=400']) {
      const r = await call('GET', `/subscriptions${query}`);
      expect(r.status, query).toBe(400);
      expect(JSON.stringify(r.body), query).toContain('subscription_filter_invalid');
    }
    assertCheckedSet({ label: 'business type keys the filter knows', checked: [...BUSINESS_TYPE_KEYS], minimum: 11, mustInclude: ['gym', 'general_retail'] });
  });

  it('a Salesperson sees only the subscriptions of businesses they provisioned', async () => {
    const repA = await newUser('sales', 'rep-a');
    const repB = await newUser('sales', 'rep-b');
    const a = await provision({ role: 'sales', id: repA });
    const b = await provision({ role: 'sales', id: repB });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    const seenByA = (await call('GET', '/subscriptions?limit=200', { role: 'sales', id: repA })).body as SubRow[];
    const ids = new Set(seenByA.map((r) => r.tenantId));
    expect(ids.has((a.body as { tenantId: string }).tenantId)).toBe(true);
    expect(ids.has((b.body as { tenantId: string }).tenantId), 'never another rep\'s business').toBe(false);
    const owned = Number((await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM platform.subscription s WHERE EXISTS (SELECT 1 FROM platform.provisioning_request pr WHERE pr.tenant_id = s.tenant_id AND pr.requested_by_platform_user_id = $1)`, [repA])).rows[0]!.n);
    expect(seenByA.length).toBe(owned);
    const everything = (await call('GET', '/subscriptions?limit=200')).body as SubRow[];
    expect(everything.length).toBeGreaterThan(seenByA.length);
  });

  it('read-only roles may look; a tenant token and an anonymous caller may not', async () => {
    expect((await call('GET', '/subscriptions?limit=1', { role: 'read_only' })).status).toBe(200);
    const tenantToken = signToken({ sub: randomUUID(), tenant_id: randomUUID(), iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 }, KEY);
    expect((await app.inject({ method: 'GET', url: '/api/platform/subscriptions', headers: { authorization: `Bearer ${tenantToken}` } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/platform/subscriptions' })).statusCode).toBe(401);
  });
});

describe('GET /tenants/:id/detail', () => {
  interface Detail { tenantId: string; businessType: string; status: string; modules: Array<{ key: string; enabled: boolean }>; usage: Array<{ metric: string; kind: string; value: number; asOf: string }>; subscriptions: SubRow[] }

  it('returns the modules, the LATEST usage aggregate per metric, and every subscription newest first', async () => {
    const made = (await provision({ role: 'super_admin' }, { businessType: 'general_retail' })).body as { tenantId: string };
    const id = made.tenantId;
    await db.query(
      `INSERT INTO platform.usage_counter (tenant_id, metric, metric_kind, as_of_date, value) VALUES
         ($1, 'branches', 'level', '2026-11-01', 1), ($1, 'branches', 'level', '2026-11-20', 3), ($1, 'orders.created', 'flow', '2026-11-10', 42)`, [id]);
    // A cancelled earlier subscription (history is never deleted).
    await db.query(`UPDATE platform.subscription SET status = 'cancelled', cancelled_at = now() WHERE tenant_id = $1`, [id]);
    await db.query(
      `INSERT INTO platform.subscription (id, tenant_id, plan_id, plan_version_id, status, current_period_start, current_period_end)
       VALUES ($1, $2, $3, $4, 'active', now(), now() + interval '30 days')`, [randomUUID(), id, planId, v2]);
    const r = await call('GET', `/tenants/${id}/detail`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const d = r.body as Detail;
    expect(d.businessType).toBe('general_retail');
    expect(d.modules.filter((m) => m.enabled).map((m) => m.key).sort()).toEqual([...defaultModulesFor('general_retail')].sort());
    expect(d.usage.sort((x, y) => x.metric.localeCompare(y.metric))).toEqual([
      { metric: 'branches', kind: 'level', value: 3, asOf: '2026-11-20' },
      { metric: 'orders.created', kind: 'flow', value: 42, asOf: '2026-11-10' }]);
    expect(d.subscriptions.map((s) => s.status), 'newest first, history kept').toEqual(['active', 'cancelled']);
    expect(d.subscriptions[0]!.planVersion).toBe(2);
    expect(d.subscriptions[0]!.priceMinor).toBe(250_000);
    expect(d.subscriptions[1]!.priceMinor, 'the earlier one keeps its own price').toBe(100_000);
  });

  it('is empty, not invented, for a business with no usage or modules beyond its own', async () => {
    const made = (await provision({ role: 'super_admin' })).body as { tenantId: string };
    const d = (await call('GET', `/tenants/${made.tenantId}/detail`)).body as Detail;
    expect(d.usage).toEqual([]);
    expect(d.subscriptions).toHaveLength(1);
  });

  it('an unknown or malformed id is a refusal, and a Salesperson cannot see another rep\'s business (same answer as not found)', async () => {
    expect((await call('GET', `/tenants/${randomUUID()}/detail`)).status).toBe(404);
    const bad = await call('GET', '/tenants/not-a-uuid/detail');
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(bad.status).toBeLessThan(500);
    const repA = await newUser('sales', 'rep-detail-a');
    const repB = await newUser('sales', 'rep-detail-b');
    const a = (await provision({ role: 'sales', id: repA })).body as { tenantId: string };
    expect((await call('GET', `/tenants/${a.tenantId}/detail`, { role: 'sales', id: repA })).status).toBe(200);
    const other = await call('GET', `/tenants/${a.tenantId}/detail`, { role: 'sales', id: repB });
    expect(other.status).toBe(404);
    expect(JSON.stringify(other.body)).toContain('tenant_unknown');
    expect(JSON.stringify(other.body), 'says nothing about whether it exists').not.toContain(a.tenantId);
  });
});

describe('a retired plan cannot be sold again', () => {
  it('refuses a new business on a retired plan, and refuses moving a subscription onto one, but lets a subscription keep its own version', async () => {
    const made = (await provision({ role: 'super_admin' })).body as { tenantId: string };
    const subId = (await db.query<{ id: string }>(`SELECT id FROM platform.subscription WHERE tenant_id = $1`, [made.tenantId])).rows[0]!.id;
    await db.query(`UPDATE platform.plan SET status = 'retired' WHERE id = $1`, [planId]);
    try {
      const fresh = await provision({ role: 'super_admin' });
      expect(fresh.status).toBe(409);
      expect(JSON.stringify(fresh.body)).toContain('plan_retired');
      // Moving to ANOTHER version of the retired plan is a new sale of it.
      const moved = await call('POST', `/subscriptions/${subId}/change`, { role: 'super_admin' }, { planVersionId: v2 });
      expect(moved.status, JSON.stringify(moved.body)).toBe(409);
      expect(JSON.stringify(moved.body)).toContain('plan_retired');
      const row = await db.query<{ plan_version_id: string }>(`SELECT plan_version_id FROM platform.subscription WHERE id = $1`, [subId]);
      expect(row.rows[0]!.plan_version_id, 'nothing moved').toBe(v1);
    } finally {
      await db.query(`UPDATE platform.plan SET status = 'active' WHERE id = $1`, [planId]);
    }
    // With the plan active again the same move is allowed: it was the retirement that refused it.
    const allowed = await call('POST', `/subscriptions/${subId}/change`, { role: 'super_admin' }, { planVersionId: v2 });
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
  });
});
