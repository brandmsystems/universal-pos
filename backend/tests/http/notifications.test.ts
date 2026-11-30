import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { ownerClient } from '../helpers/db.js';
import { signToken } from '../../src/modules/authentication/jwt.js';
import { planeGuard } from '../../src/middleware/security/planeGuards.js';
import { registerPlatformRoute } from '../../src/middleware/platformRoute.js';
import { resetRegistry } from '../../src/middleware/routeRegistry.js';
import { toErrorResponse } from '../../src/utils/errors/errors.js';
import { platformRoutes } from '../../src/routes/index.js';
import { platformHandlers } from '../../src/routes/handlers/platform.js';
import { isUnserved } from '../../src/routes/lookup.js';
import { seedPermissionCatalogue, seedPlatformAuthz } from '../../src/modules/authz/seed.js';
import { ensureStandardPlans } from '../../src/modules/platform/planCatalogue.js';

/**
 * The staff notification feed. Every item is a statement about a row that already exists, so each test
 * builds the row that should raise it, checks the item appears with the right words and severity, and
 * checks what each role may and may not see. The feed reads only `platform` tables and stores nothing.
 */

const KEY = 'notifications-signing-key-long-enough-for-hs256';
let db: pg.Client;
let pool: pg.Pool;
let app: FastifyInstance;
let proVersion: string;
const users = new Map<string, string>();

const token = (role: string): string => {
  const now = Math.floor(Date.now() / 1000);
  return signToken({ sub: users.get(role)!, platform_role: role, iat: now, exp: now + 900 }, KEY);
};
interface Item { id: string; kind: string; severity: string; title: string; detail: string; occurredAt: string; tenantId: string | null; tenantName: string | null }
async function call(method: 'GET' | 'POST' | 'PATCH', url: string, role = 'super_admin', payload?: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const response = await app.inject({
    method, url: `/api/platform${url}`,
    headers: { authorization: `Bearer ${token(role)}`, ...(payload === undefined ? {} : { 'content-type': 'application/json', 'idempotency-key': `idem-${randomUUID()}` }) },
    ...(payload === undefined ? {} : { payload: payload as never }),
  });
  return { status: response.statusCode, body: response.json() };
}
const feed = async (role = 'super_admin', query = '?limit=100'): Promise<Item[]> => (await call('GET', `/notifications${query}`, role)).body as Item[];
async function user(role: string, label: string): Promise<{ id: string; email: string }> {
  const roleId = (await db.query<{ id: string }>(`SELECT id FROM platform.platform_role WHERE key = $1`, [role])).rows[0]!.id;
  const id = randomUUID();
  const email = `${label}-${id.slice(0, 8)}@platform.test`;
  await db.query(`INSERT INTO platform.platform_user (id, email, password_hash, full_name, platform_role_id) VALUES ($1, $2, 'argon2id$stub', $3, $4)`, [id, email, label, roleId]);
  return { id, email };
}
const provision = async (name: string): Promise<{ tenantId: string }> => {
  const r = await call('POST', '/tenants', 'super_admin', {
    slug: `nt-${randomUUID().slice(0, 8)}`, name, currency: 'INR', timezone: 'Asia/Kolkata', ownerEmail: `nt-${randomUUID()}@o.test`,
    ownerName: 'Owner', firstBranchName: 'Main', planVersionId: proVersion, taxJurisdiction: 'IN',
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { tenantId: string };
};

beforeAll(async () => {
  db = ownerClient();
  await db.connect();
  pool = new pg.Pool({ connectionString: process.env['DATABASE_URL_OWNER']!, max: 6 });
  await seedPermissionCatalogue(db);
  await seedPlatformAuthz(db);
  await ensureStandardPlans(db, null);
  proVersion = (await db.query<{ id: string }>(`SELECT pv.id FROM platform.plan_version pv JOIN platform.plan p ON p.id = pv.plan_id WHERE p.key = 'pro' ORDER BY pv.version DESC LIMIT 1`)).rows[0]!.id;
  for (const role of ['super_admin', 'support', 'billing', 'read_only', 'sales']) users.set(role, (await user(role, `nf-${role}`)).id);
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

describe('what raises a notification', () => {
  it('a new business, a restricted business, an ending subscription and a past-due one each appear with their own words and severity', async () => {
    const fresh = await provision('Notify Fresh Cafe');
    const locked = await provision('Notify Locked Cafe');
    const ending = await provision('Notify Ending Cafe');
    const off = await call('POST', `/tenants/${locked.tenantId}/deactivate`, 'super_admin', { reason: 'notification test: switched off by a Super Admin' });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    await db.query(`UPDATE platform.subscription SET current_period_end = now() + interval '3 days' WHERE tenant_id = $1`, [ending.tenantId]);
    const items = await feed();
    const mine = (id: string, kind: string): Item | undefined => items.find((i) => i.tenantId === id && i.kind === kind);

    expect(mine(fresh.tenantId, 'tenant_registered')).toMatchObject({ severity: 'info', title: 'New business registered', tenantName: 'Notify Fresh Cafe' });
    expect(mine(fresh.tenantId, 'tenant_registered')!.detail).toContain('Notify Fresh Cafe (restaurant)');
    expect(mine(locked.tenantId, 'tenant_restricted')).toMatchObject({ severity: 'attention', title: 'Business restricted' });
    expect(mine(locked.tenantId, 'tenant_restricted')!.detail).toBe('Notify Locked Cafe is deactivated');
    expect(mine(ending.tenantId, 'subscription_ending')).toMatchObject({ severity: 'attention', title: 'Subscription ending soon' });
    expect(mine(fresh.tenantId, 'subscription_ending'), 'a 14-day trial is not ending soon').toBeUndefined();

    await db.query(`UPDATE platform.subscription SET status = 'past_due' WHERE tenant_id = $1`, [ending.tenantId]);
    expect(((await feed()).find((i) => i.tenantId === ending.tenantId && i.kind === 'subscription_past_due'))).toMatchObject({ severity: 'critical', title: 'Subscription past due' });
    await db.query(`UPDATE platform.subscription SET status = 'expired' WHERE tenant_id = $1`, [ending.tenantId]);
    expect(((await feed()).find((i) => i.tenantId === ending.tenantId && i.kind === 'subscription_expired'))).toMatchObject({ severity: 'critical', title: 'Subscription expired' });
  });

  it('a failed payment, a failed background job, a locked account and repeated failed sign-ins each appear', async () => {
    const t = await provision('Notify Payment Cafe');
    await db.query(
      `INSERT INTO platform.gateway_payment (id, tenant_id, gateway, gateway_payment_id, amount_minor, currency, status, failure_code)
       VALUES ($1, $2, 'testpay', $3, 118000, 'INR', 'failed', 'card_declined')`, [randomUUID(), t.tenantId, `pay_${randomUUID()}`]);
    const jobName = `nf_job_${randomUUID().slice(0, 6)}`;
    await db.query(`INSERT INTO platform.job_run (id, job_name, started_at, finished_at, outcome, detail, duration_ms, ran_by) VALUES ($1, $2, now(), now(), 'failed', 'could not reach the gateway', 12, 'test-host')`, [randomUUID(), jobName]);
    const victim = await user('support', 'nf-locked');
    await db.query(`UPDATE platform.platform_user SET locked_until = now() + interval '10 minutes' WHERE id = $1`, [victim.id]);
    const guessed = `guess-${randomUUID().slice(0, 6)}@platform.test`;
    for (let i = 0; i < 5; i += 1) {
      await db.query(`INSERT INTO platform.auth_attempt (id, method, outcome, reason, claimed_subject, request_id) VALUES ($1, 'password', 'rejected', 'credential_invalid', $2, $3)`, [randomUUID(), guessed.toUpperCase(), `req-${i}`]);
    }
    const items = await feed();
    expect(items.find((i) => i.kind === 'payment_failed' && i.tenantId === t.tenantId)).toMatchObject({ severity: 'attention', title: 'Payment failed', detail: 'Notify Payment Cafe: INR 1180.00 (card_declined)' });
    expect(items.find((i) => i.kind === 'job_failed' && i.detail.startsWith(jobName))).toMatchObject({ severity: 'critical', title: 'Background job failed', detail: `${jobName}: could not reach the gateway` });
    expect(items.find((i) => i.kind === 'account_locked' && i.detail.startsWith(victim.email))).toMatchObject({ severity: 'critical', title: 'Platform account locked' });
    expect(items.find((i) => i.kind === 'signin_failures' && i.detail.includes(guessed)), 'matched case-insensitively').toMatchObject({ severity: 'attention', title: 'Repeated failed sign-ins' });
    expect(items.find((i) => i.kind === 'signin_failures' && i.detail.includes(guessed))!.detail).toContain('5 refused sign-ins');
    // Four failures are not a pattern.
    const few = `few-${randomUUID().slice(0, 6)}@platform.test`;
    for (let i = 0; i < 4; i += 1) await db.query(`INSERT INTO platform.auth_attempt (id, method, outcome, reason, claimed_subject, request_id) VALUES ($1, 'password', 'rejected', 'credential_invalid', $2, $3)`, [randomUUID(), few, `req-${i}`]);
    expect((await feed()).some((i) => i.detail.includes(few))).toBe(false);
  });

  it('an account change made through the API raises an item naming the account and who did it', async () => {
    const target = await user('read_only', 'nf-target');
    expect((await call('POST', `/users/${target.id}/sessions/revoke`)).status).toBe(200);
    const items = await feed();
    const item = items.find((i) => i.kind === 'account_change' && i.title === 'Platform user sessions ended' && i.detail.startsWith(target.email))!;
    expect(item, 'the revocation is in the feed').toBeDefined();
    expect(item.detail).toContain('by nf-super_admin');
    expect(item.severity).toBe('info');
  });

  it('an item\'s id is stable for the same fact, so a browser can remember it was seen', async () => {
    const a = await feed();
    const b = await feed();
    const idsA = a.filter((i) => i.kind === 'tenant_registered').map((i) => i.id);
    const idsB = b.filter((i) => i.kind === 'tenant_registered').map((i) => i.id);
    expect(idsA.length).toBeGreaterThan(0);
    expect(idsB.slice(0, idsA.length)).toEqual(idsA);
    expect(new Set(a.map((i) => i.id)).size, 'no id repeats within one feed').toBe(a.length);
  });
});

describe('who sees what', () => {
  it('the feed is newest first and capped by limit (clamped to 1..100)', async () => {
    const items = await feed('super_admin', '?limit=100');
    const stamps = items.map((i) => i.occurredAt);
    expect(stamps).toEqual([...stamps].sort().reverse());
    expect((await feed('super_admin', '?limit=3')).length).toBeLessThanOrEqual(3);
    expect((await feed('super_admin', '?limit=0')).length, 'zero is clamped up to one').toBe(1);
    expect((await feed('super_admin', '?limit=100000')).length).toBeLessThanOrEqual(100);
  });

  it('each section is shown only to a role that holds the key that reads it', async () => {
    const kinds = async (role: string): Promise<Set<string>> => new Set((await feed(role)).map((i) => i.kind));
    const admin = await kinds('super_admin');
    for (const kind of ['tenant_registered', 'signin_failures', 'account_change', 'account_locked']) expect(admin.has(kind), `super admin: ${kind}`).toBe(true);
    // read_only holds tenant/subscription/payment/invoice/settings views, but not user.view or audit.view.
    const readOnly = await kinds('read_only');
    expect(readOnly.has('tenant_registered')).toBe(true);
    expect(readOnly.has('payment_failed')).toBe(true);
    expect(readOnly.has('job_failed')).toBe(true);
    for (const kind of ['signin_failures', 'account_locked', 'account_change']) expect(readOnly.has(kind), `read_only must not see ${kind}`).toBe(false);
    // support and billing hold audit.view (account changes) but not user.view (security).
    for (const role of ['support', 'billing']) {
      const seen = await kinds(role);
      expect(seen.has('account_change'), `${role}: account changes`).toBe(true);
      for (const kind of ['signin_failures', 'account_locked']) expect(seen.has(kind), `${role} must not see ${kind}`).toBe(false);
    }
  });

  it('a Salesperson has no feed at all: it is empty, not an error, and carries nothing of other reps\' businesses', async () => {
    const r = await call('GET', '/notifications?limit=100', 'sales');
    expect(r.status).toBe(200);
    expect(r.body).toEqual([]);
  });

  it('refuses a tenant token and an anonymous caller', async () => {
    const tenantToken = signToken({ sub: randomUUID(), tenant_id: randomUUID(), iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 }, KEY);
    expect((await app.inject({ method: 'GET', url: '/api/platform/notifications', headers: { authorization: `Bearer ${tenantToken}` } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/platform/notifications' })).statusCode).toBe(401);
  });

  it('the feed names no tenant order, bill or customer: only control-plane facts (the response keys are fixed)', async () => {
    for (const item of await feed()) {
      expect(Object.keys(item).sort()).toEqual(['detail', 'id', 'kind', 'occurredAt', 'severity', 'tenantId', 'tenantName', 'title']);
    }
  });
});
