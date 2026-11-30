import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BUSINESS_MODULE_KEYS, BUSINESS_TYPES, defaultModulesFor } from '@universalpos/shared';
import { assertCheckedSet, ownerClient } from '../helpers/db.js';
import { buildServer } from '../../src/server/app.js';
import { resetRegistry, type RouteDefinition } from '../../src/middleware/routeRegistry.js';
import { signToken } from '../../src/modules/authentication/jwt.js';
import { allRoutes } from '../../src/routes/index.js';
import { isUnserved, mergeHandlers } from '../../src/routes/lookup.js';
import { posHandlers } from '../../src/routes/handlers/pos.js';
import { syncHandlers } from '../../src/routes/handlers/sync.js';
import { adminHandlers } from '../../src/routes/handlers/admin.js';
import { staffHandlers } from '../../src/routes/handlers/staff.js';
import { reportHandlers } from '../../src/routes/handlers/reports.js';
import { crmHandlers } from '../../src/routes/handlers/crm.js';
import { planHandlers } from '../../src/routes/handlers/plan.js';
import { setupHandlers } from '../../src/routes/handlers/setup.js';
import { accessHandlers } from '../../src/routes/handlers/access.js';
import { platformHandlers } from '../../src/routes/handlers/platform.js';
import { authHandlers } from '../../src/routes/handlers/auth.js';
import { seedPermissionCatalogue, seedPlatformAuthz } from '../../src/modules/authz/seed.js';
import { ensureStandardPlans } from '../../src/modules/platform/planCatalogue.js';
import { RedisEntitlementCache, createRedis } from '../../src/modules/platform/redisEntitlementCache.js';
import { entitlementInvalidationConsumer } from '../../src/modules/notifications/outboxConsumers.js';
import { slugify } from '../../src/modules/platform/slug.js';

/**
 * Tenant modules, end to end (Phase 1): a tenant is provisioned with the modules its
 * business type starts with (or the ones the wizard chose), the control plane
 * publishes them in the entitlement document, and a route that belongs to a module
 * is refused with 402 `module_disabled` when it is off. A restaurant that existed
 * before modules keeps every route it had.
 */

const KEY = 'module-gates-signing-key-long-enough-for-hs256';
let db: pg.Client;
let appPool: pg.Pool;
let ownerPool: pg.Pool;
let redis: ReturnType<typeof createRedis>;
let app: FastifyInstance;
let rep: string;
let proVersion: string;
let routes: readonly RouteDefinition[];

function repToken(): string {
  const now = Math.floor(Date.now() / 1000);
  return signToken({ sub: rep, platform_role: 'sales', iat: now, exp: now + 600 }, KEY);
}

const platformHeaders = () => ({
  authorization: `Bearer ${repToken()}`, 'content-type': 'application/json', 'idempotency-key': `idem-${randomUUID()}`,
});

interface Made { tenantId: string; slug: string; token: string }

async function createTenant(payload: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown>; made?: Made }> {
  const slug = `${slugify('Module Probe')}-${randomUUID().slice(0, 6)}`;
  const email = `manager@${slug}.test`;
  const password = `${slug}-password`;
  const response = await app.inject({
    method: 'POST', url: '/api/platform/tenants', headers: platformHeaders(),
    payload: {
      slug, name: 'Module Probe', currency: 'INR', timezone: 'Asia/Kolkata', ownerEmail: email,
      ownerName: 'Probe Manager', firstBranchName: 'Main', planVersionId: proVersion, taxJurisdiction: 'IN',
      ...payload,
    },
  });
  const body = response.json() as Record<string, unknown>;
  if (response.statusCode !== 200) return { status: response.statusCode, body };
  const tenantId = body['tenantId'] as string;
  const accepted = await app.inject({
    method: 'POST', url: '/api/auth/invite/accept', headers: { 'content-type': 'application/json' },
    payload: { token: body['inviteToken'], password },
  });
  expect(accepted.statusCode, accepted.body).toBe(200);
  const login = await app.inject({
    method: 'POST', url: `/api/auth/${slug}/login`, headers: { 'content-type': 'application/json' },
    payload: { email, password },
  });
  expect(login.statusCode, login.body).toBe(200);
  return { status: 200, body, made: { tenantId, slug, token: (login.json() as { accessToken: string }).accessToken } };
}

const ticketsStatus = async (made: Made): Promise<{ status: number; body: string }> => {
  const response = await app.inject({
    method: 'GET', url: `/api/t/pos/order/${randomUUID()}/tickets`,
    headers: { authorization: `Bearer ${made.token}` },
  });
  return { status: response.statusCode, body: response.body };
};

const newestModules = async (tenantId: string): Promise<string[]> => {
  const row = (await db.query<{ modules: Record<string, boolean> }>(
    `SELECT modules FROM platform.entitlement_document WHERE tenant_id = $1 ORDER BY version DESC LIMIT 1`,
    [tenantId])).rows[0]!;
  return Object.keys(row.modules).sort();
};

async function deliverLatestInvalidation(tenantId: string): Promise<void> {
  const latest = (await db.query<{ version: string }>(
    `SELECT version::text FROM platform.entitlement_document WHERE tenant_id = $1 ORDER BY version DESC LIMIT 1`,
    [tenantId])).rows[0]!;
  const message = await db.query<{ id: string }>(
    `SELECT id FROM platform.outbox WHERE topic = 'entitlement.invalidate' AND dedupe_key = $1`,
    [`${tenantId}:${latest.version}`]);
  expect(message.rowCount).toBe(1);
  await entitlementInvalidationConsumer.handle(db, {
    id: message.rows[0]!.id, topic: 'entitlement.invalidate', tenantId, payload: {}, attempts: 0,
  } as never);
}

beforeAll(async () => {
  db = ownerClient();
  await db.connect();
  await seedPermissionCatalogue(db);
  await seedPlatformAuthz(db);
  const roleId = (await db.query<{ id: string }>(
    `SELECT id FROM platform.platform_role WHERE key = 'sales'`)).rows[0]!.id;
  rep = randomUUID();
  await db.query(
    `INSERT INTO platform.platform_user (id, email, password_hash, full_name, platform_role_id)
     VALUES ($1, $2, 'argon2id$stub', 'Module Rep', $3)`, [rep, `modules+${rep}@platform.test`, roleId]);
  proVersion = (await ensureStandardPlans(db, rep)).get('pro')!;

  redis = createRedis(process.env['REDIS_URL'] ?? 'redis://localhost:6381');
  await redis.connect();
  appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL_APP']!, max: 6 });
  ownerPool = new pg.Pool({ connectionString: process.env['DATABASE_URL_OWNER']!, max: 2 });
  resetRegistry();
  const handlers = mergeHandlers(
    posHandlers(), syncHandlers(), adminHandlers(), staffHandlers(),
    reportHandlers(), crmHandlers(), planHandlers(), setupHandlers(), accessHandlers(),
    platformHandlers(KEY), authHandlers(KEY));
  routes = allRoutes(handlers).filter((r) => !isUnserved(r.handler));
  app = buildServer({
    pool: appPool, ownerPool, jwtKey: KEY, routes, entitlements: new RedisEntitlementCache(redis),
  }, new Set(routes.map((r) => `${r.method} ${r.url}`)));
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
  await redis?.quit();
  await db?.end();
});

describe('the module catalogue is derived from the registry', () => {
  it('names every module any type uses, once, and every type starts with the till', () => {
    assertCheckedSet({
      label: 'business modules', checked: [...BUSINESS_MODULE_KEYS], minimum: 20,
      mustInclude: ['pos', 'kitchen', 'kot', 'tables', 'prescriptions', 'appointments', 'barcode_checkout'],
    });
    expect(new Set(BUSINESS_MODULE_KEYS).size).toBe(BUSINESS_MODULE_KEYS.length);
    for (const type of Object.values(BUSINESS_TYPES)) {
      expect(defaultModulesFor(type.key)).toContain('pos');
    }
  });
});

describe('provisioning configures the modules', () => {
  it('a restaurant, with no modules named, gets the restaurant defaults', async () => {
    const { made } = await createTenant({});
    expect(await newestModules(made!.tenantId)).toEqual([...defaultModulesFor('restaurant')].sort());
  });

  it('a general-retail business gets the retail defaults, and no kitchen', async () => {
    const { made } = await createTenant({ businessType: 'general_retail' });
    const modules = await newestModules(made!.tenantId);
    expect(modules).toEqual([...defaultModulesFor('general_retail')].sort());
    expect(modules).not.toContain('kitchen');
    expect(modules).not.toContain('kot');
  });

  it('the wizard may choose the modules; the table and the document agree', async () => {
    const { made } = await createTenant({ businessType: 'general_retail', modules: ['pos', 'products'] });
    expect(await newestModules(made!.tenantId)).toEqual(['pos', 'products']);
    const rows = await db.query<{ module_key: string }>(
      `SELECT module_key FROM platform.tenant_module WHERE tenant_id = $1 AND enabled ORDER BY module_key`,
      [made!.tenantId]);
    expect(rows.rows.map((r) => r.module_key)).toEqual(['pos', 'products']);
  });

  it('refuses a request without the till, and an unknown module, creating nothing', async () => {
    const before = (await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.tenant`)).rows[0]!.n;
    const noTill = await createTenant({ modules: ['kitchen'] });
    expect(noTill.status).toBe(400);
    expect(noTill.body['error']).toBe('tenant_modules_invalid');
    const unknown = await createTenant({ modules: ['pos', 'time_machine'] });
    expect(unknown.status).toBe(400);
    expect(unknown.body['error']).toBe('tenant_modules_invalid');
    const after = (await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.tenant`)).rows[0]!.n;
    expect(after, 'a refused wizard leaves no half-made tenant').toBe(before);
  });
});

describe('a route of a module is enforced on the backend', () => {
  it('the KOT routes are declared against the kot module, and the tables routes against tables', () => {
    const gated = routes.filter((r) => r.plan !== undefined && JSON.stringify(r.plan).includes('"module"'));
    assertCheckedSet({
      label: 'module-gated routes', checked: gated.map((r) => `${r.method} ${r.url}`), minimum: 7,
      mustInclude: ['POST /pos/order/:id/fire', 'GET /pos/order/:id/tickets', 'POST /pos/session'],
    });
  });

  it('a restaurant passes the gate; a retail business without the module gets 402 module_disabled', async () => {
    const restaurant = (await createTenant({})).made!;
    const passed = await ticketsStatus(restaurant);
    expect(passed.status, passed.body).not.toBe(402);

    const retail = (await createTenant({ businessType: 'general_retail' })).made!;
    const refused = await ticketsStatus(retail);
    expect(refused.status).toBe(402);
    expect(JSON.parse(refused.body).error).toBe('module_disabled');
  });

  it('switching the module on republishes the document and opens the route; off closes it again', async () => {
    const retail = (await createTenant({ businessType: 'general_retail' })).made!;
    expect((await ticketsStatus(retail)).status).toBe(402);

    const patch = (modules: string[]) => app.inject({
      method: 'PATCH', url: `/api/platform/tenants/${retail.tenantId}`, headers: platformHeaders(), payload: { modules },
    });
    const on = await patch([...defaultModulesFor('general_retail'), 'kot']);
    expect(on.statusCode, on.body).toBe(200);
    await deliverLatestInvalidation(retail.tenantId);
    expect(await newestModules(retail.tenantId)).toContain('kot');
    const opened = await ticketsStatus(retail);
    expect(opened.status, opened.body).not.toBe(402);

    const off = await patch([...defaultModulesFor('general_retail')]);
    expect(off.statusCode, off.body).toBe(200);
    await deliverLatestInvalidation(retail.tenantId);
    expect((await ticketsStatus(retail)).status).toBe(402);
    // Switched off is a row kept as history, not a deleted one.
    const kept = await db.query<{ enabled: boolean }>(
      `SELECT enabled FROM platform.tenant_module WHERE tenant_id = $1 AND module_key = 'kot'`, [retail.tenantId]);
    expect(kept.rows[0]!.enabled).toBe(false);
  });

  it('the till cannot be switched off, and a tenant request cannot name modules at all', async () => {
    const retail = (await createTenant({ businessType: 'general_retail' })).made!;
    const noTill = await app.inject({
      method: 'PATCH', url: `/api/platform/tenants/${retail.tenantId}`, headers: platformHeaders(),
      payload: { modules: ['products'] },
    });
    expect(noTill.statusCode).toBe(400);
    // A tenant (manager) token on the control-plane route is refused by the plane guard.
    const tenantTry = await app.inject({
      method: 'PATCH', url: `/api/platform/tenants/${retail.tenantId}`,
      headers: { authorization: `Bearer ${retail.token}`, 'content-type': 'application/json' },
      payload: { modules: ['pos', 'kot'] },
    });
    expect([401, 403]).toContain(tenantTry.statusCode);
    expect(await newestModules(retail.tenantId)).not.toContain('kot');
  });
});

describe('restaurants that existed before modules keep everything', () => {
  it("the migration's own backfill gives a restaurant the six restaurant modules, and its document too", async () => {
    // Runs the statements of 0091 itself against a restaurant stripped of its rows, inside a
    // transaction that is rolled back; ON CONFLICT lets it skip tenants that already have theirs.
    const { made } = await createTenant({});
    const sql = readFileSync(resolve(__dirname, '../../../database/migrations/0091_tenant_modules.up.sql'), 'utf8');
    const statements = sql.split(';').map((s) => s.replace(/^\s*--.*$/gm, '').trim());
    const backfill = statements.find((s) => s.startsWith('INSERT INTO platform.tenant_module'));
    const documents = statements.find((s) => s.startsWith('UPDATE platform.entitlement_document'));
    expect(backfill, 'the migration still has its backfill').toBeTruthy();
    expect(documents, 'the migration still backfills published documents').toBeTruthy();
    await db.query('BEGIN');
    try {
      await db.query(`DELETE FROM platform.tenant_module WHERE tenant_id = $1`, [made!.tenantId]);
      await db.query(`UPDATE platform.entitlement_document SET modules = '{}'::jsonb WHERE tenant_id = $1`, [made!.tenantId]);
      await db.query(`${backfill!} ON CONFLICT DO NOTHING`);
      await db.query(documents!);
      expect(await newestModules(made!.tenantId)).toEqual([...defaultModulesFor('restaurant')].sort());
      const rows = await db.query(`SELECT 1 FROM platform.tenant_module WHERE tenant_id = $1 AND enabled`, [made!.tenantId]);
      expect(rows.rowCount).toBe(6);
    } finally {
      await db.query('ROLLBACK');
    }
  });
});

/* ---------------------------------------------------- Phase 2 reads (dashboards) --- */

describe('the dashboards read what the API says', () => {
  let adminId: string;
  const adminToken = (): string => {
    const now = Math.floor(Date.now() / 1000);
    return signToken({ sub: adminId, platform_role: 'super_admin', iat: now, exp: now + 600 }, KEY);
  };

  beforeAll(async () => {
    const roleId = (await db.query<{ id: string }>(
      `SELECT id FROM platform.platform_role WHERE key = 'super_admin'`)).rows[0]!.id;
    adminId = randomUUID();
    await db.query(
      `INSERT INTO platform.platform_user (id, email, password_hash, full_name, platform_role_id)
       VALUES ($1, $2, 'argon2id$stub', 'Dash Admin', $3)`, [adminId, `dash+${adminId}@platform.test`, roleId]);
  });

  it('the entitlement read names the enabled modules, which is what the manager sidebar follows', async () => {
    const { made } = await createTenant({ businessType: 'general_retail' });
    const read = await app.inject({
      method: 'GET', url: '/api/t/admin/entitlements', headers: { authorization: `Bearer ${made!.token}` },
    });
    expect(read.statusCode, read.body).toBe(200);
    expect((read.json() as { modules: string[] }).modules).toEqual([...defaultModulesFor('general_retail')].sort());
  });

  it('GET /audit/recent: the Super Admin reads the newest decisions, newest first, without their payloads', async () => {
    const created = await app.inject({
      method: 'POST', url: '/api/platform/tenants', headers: { ...platformHeaders(), authorization: `Bearer ${adminToken()}` },
      payload: {
        slug: `feed-${randomUUID().slice(0, 8)}`, name: 'Feed Probe', currency: 'INR', timezone: 'Asia/Kolkata',
        ownerEmail: `feed-${randomUUID()}@o.test`, ownerName: 'Owner', firstBranchName: 'Main',
        planVersionId: proVersion, taxJurisdiction: 'IN',
      },
    });
    expect(created.statusCode, created.body).toBe(200);
    // A tenant-targeted decision (an edit) names the business; provisioning has no id until it ends.
    const edited = await app.inject({
      method: 'PATCH', url: `/api/platform/tenants/${(created.json() as { tenantId: string }).tenantId}`,
      headers: { ...platformHeaders(), authorization: `Bearer ${adminToken()}` }, payload: { name: 'Feed Probe' },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    const feed = await app.inject({
      method: 'GET', url: '/api/platform/audit/recent?limit=5', headers: { authorization: `Bearer ${adminToken()}` },
    });
    expect(feed.statusCode, feed.body).toBe(200);
    const rows = feed.json() as Array<Record<string, unknown>>;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(5);
    expect(rows.some((row) => row['action'] === 'tenant.edited' && row['tenantName'] === 'Feed Probe'),
      'the edit is in the feed, naming the business').toBe(true);
    expect(rows.some((row) => row['action'] === 'tenant.provisioned')).toBe(true);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(
        ['action', 'actorEmail', 'actorRole', 'occurredAt', 'targetType', 'tenantId', 'tenantName']);
    }
    const stamps = rows.map((row) => String(row['occurredAt']));
    expect(stamps, 'newest first').toEqual([...stamps].sort().reverse());
  });

  it('refuses a role without platform.audit.view (a Sales person), and a tenant token', async () => {
    const sales = await app.inject({ method: 'GET', url: '/api/platform/audit/recent', headers: { authorization: `Bearer ${repToken()}` } });
    expect(sales.statusCode).toBe(403);
    const { made } = await createTenant({});
    const tenant = await app.inject({ method: 'GET', url: '/api/platform/audit/recent', headers: { authorization: `Bearer ${made!.token}` } });
    expect([401, 403]).toContain(tenant.statusCode);
  });

  it('clamps the limit: zero or a flood still answers with between 1 and 50 rows', async () => {
    for (const limit of ['0', '-3', '100000']) {
      const feed = await app.inject({
        method: 'GET', url: `/api/platform/audit/recent?limit=${limit}`, headers: { authorization: `Bearer ${adminToken()}` },
      });
      expect(feed.statusCode, limit).toBe(200);
      const length = (feed.json() as unknown[]).length;
      expect(length).toBeGreaterThanOrEqual(1);
      expect(length).toBeLessThanOrEqual(50);
    }
  });
});

/* ---------------------------------------------------- Phase 2 slice A: Audit Logs --- */

describe('GET /api/platform/audit: the Audit Logs page reads the log, filtered and paged', () => {
  const users = new Map<string, string>();
  const tokenFor = (role: string): string => {
    const now = Math.floor(Date.now() / 1000);
    return signToken({ sub: users.get(role)!, platform_role: role, iat: now, exp: now + 600 }, KEY);
  };
  const read = async (query: string, role = 'super_admin') => app.inject({
    method: 'GET', url: `/api/platform/audit${query}`, headers: { authorization: `Bearer ${tokenFor(role)}` },
  });
  interface Page { rows: Array<Record<string, unknown>>; next: string | null }
  let tenantId: string;

  beforeAll(async () => {
    for (const role of ['super_admin', 'support', 'billing', 'read_only']) {
      const roleId = (await db.query<{ id: string }>(`SELECT id FROM platform.platform_role WHERE key = $1`, [role])).rows[0]!.id;
      const id = randomUUID();
      await db.query(
        `INSERT INTO platform.platform_user (id, email, password_hash, full_name, platform_role_id)
         VALUES ($1, $2, 'argon2id$stub', $3, $4)`, [id, `audit-${role}+${id}@platform.test`, `Audit ${role}`, roleId]);
      users.set(role, id);
    }
    // Three edits of one business (provisioning names no tenant id, so it is not one of them), so there is something to filter and page through.
    const created = await app.inject({
      method: 'POST', url: '/api/platform/tenants', headers: { ...platformHeaders(), authorization: `Bearer ${tokenFor('super_admin')}` },
      payload: {
        slug: `aud-${randomUUID().slice(0, 8)}`, name: 'Audit Probe', currency: 'INR', timezone: 'Asia/Kolkata',
        ownerEmail: `aud-${randomUUID()}@o.test`, ownerName: 'Owner', firstBranchName: 'Main',
        planVersionId: proVersion, taxJurisdiction: 'IN',
      },
    });
    expect(created.statusCode, created.body).toBe(200);
    tenantId = (created.json() as { tenantId: string }).tenantId;
    for (const name of ['Audit Probe', 'Audit Probe Two', 'Audit Probe Three']) {
      const edit = await app.inject({
        method: 'PATCH', url: `/api/platform/tenants/${tenantId}`,
        headers: { ...platformHeaders(), authorization: `Bearer ${tokenFor('super_admin')}` }, payload: { name },
      });
      expect(edit.statusCode, edit.body).toBe(200);
    }
  });

  it('returns rows newest first with exactly the documented fields, and never a before/after image', async () => {
    const response = await read('?limit=20');
    expect(response.statusCode, response.body).toBe(200);
    const page = response.json() as Page;
    expect(page.rows.length).toBeGreaterThanOrEqual(3);
    for (const row of page.rows) {
      expect(Object.keys(row).sort()).toEqual(
        ['action', 'actorEmail', 'actorRole', 'changedFields', 'id', 'ip', 'occurredAt', 'requestId', 'targetId', 'targetType', 'tenantId', 'tenantName']);
      expect(Array.isArray(row['changedFields'])).toBe(true);
    }
    const stamps = page.rows.map((row) => String(row['occurredAt']));
    expect(stamps, 'newest first').toEqual([...stamps].sort().reverse());
    const edited = page.rows.find((row) => row['action'] === 'tenant.edited')!;
    expect((edited['changedFields'] as string[]).length, 'an edit names the fields it wrote').toBeGreaterThan(0);
    expect(JSON.stringify(page)).not.toMatch(/"(before|after)"/);
  });

  it('filters by tenant, action, actor and date, and each filter actually narrows', async () => {
    const byTenant = (await read(`?tenant=${tenantId}&limit=200`).then((r) => r.json())) as Page;
    expect(byTenant.rows.length).toBeGreaterThanOrEqual(3);
    expect(byTenant.rows.every((row) => row['tenantId'] === tenantId)).toBe(true);

    const byAction = (await read(`?tenant=${tenantId}&action=tenant.edited`).then((r) => r.json())) as Page;
    expect(byAction.rows.length).toBe(3);
    expect(byAction.rows.every((row) => row['action'] === 'tenant.edited')).toBe(true);

    const byActor = (await read(`?tenant=${tenantId}&actor=AUDIT-SUPER_ADMIN`).then((r) => r.json())) as Page;
    expect(byActor.rows.length, 'case-insensitive part of the actor email').toBeGreaterThanOrEqual(3);
    const none = (await read(`?tenant=${tenantId}&actor=nobody-has-this-email`).then((r) => r.json())) as Page;
    expect(none.rows).toEqual([]);

    const future = (await read(`?from=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString())}`).then((r) => r.json())) as Page;
    expect(future.rows).toEqual([]);
    const past = (await read(`?to=${encodeURIComponent(new Date(Date.now() - 365 * 86_400_000).toISOString())}&tenant=${tenantId}`).then((r) => r.json())) as Page;
    expect(past.rows).toEqual([]);
  });

  it('treats % and _ in a search as literal characters, not wildcards', async () => {
    const percent = (await read('?actor=%25&limit=200').then((r) => r.json())) as Page;
    expect(percent.rows, 'no email contains a literal %').toEqual([]);
    const underscore = (await read('?action=tenant_edited&limit=200').then((r) => r.json())) as Page;
    expect(underscore.rows, '_ must not match the dot in tenant.edited').toEqual([]);
  });

  it('pages by cursor without skipping or repeating a row', async () => {
    const whole = (await read(`?tenant=${tenantId}&limit=200`).then((r) => r.json())) as Page;
    expect(whole.next).toBeNull();
    const first = (await read(`?tenant=${tenantId}&limit=2`).then((r) => r.json())) as Page;
    expect(first.rows).toHaveLength(2);
    expect(first.next, 'more rows remain').not.toBeNull();
    const second = (await read(`?tenant=${tenantId}&limit=2&cursor=${encodeURIComponent(first.next!)}`).then((r) => r.json())) as Page;
    const seen = [...first.rows, ...second.rows].map((row) => row['id']);
    expect(seen).toEqual(whole.rows.slice(0, seen.length).map((row) => row['id']));
    expect(new Set(seen).size, 'no repeats').toBe(seen.length);
  });

  it('refuses a malformed date, tenant or cursor with the named 400', async () => {
    for (const query of ['?from=not-a-date', '?to=31-31-2031x', '?tenant=not-a-uuid', '?cursor=garbage']) {
      const response = await read(query);
      expect(response.statusCode, `${query}: ${response.body}`).toBe(400);
      expect(response.body, query).toContain('audit_filter_invalid');
    }
  });

  it('is open to the roles that hold platform.audit.view and closed to the rest', async () => {
    const holders = await db.query<{ key: string }>(
      `SELECT r.key FROM platform.platform_role r
         JOIN platform.platform_role_permission rp ON rp.platform_role_id = r.id
        WHERE rp.permission_key = 'platform.audit.view' ORDER BY r.key`);
    expect(holders.rows.map((r) => r.key), 'the roles the matrix gives it to').toEqual(['billing', 'super_admin', 'support']);
    for (const role of ['super_admin', 'support', 'billing']) expect((await read('?limit=1', role)).statusCode, role).toBe(200);
    expect((await read('?limit=1', 'read_only')).statusCode, 'read_only').toBe(403);
    const sales = await app.inject({ method: 'GET', url: '/api/platform/audit', headers: { authorization: `Bearer ${repToken()}` } });
    expect(sales.statusCode, 'sales').toBe(403);
    const { made } = await createTenant({});
    const tenant = await app.inject({ method: 'GET', url: '/api/platform/audit', headers: { authorization: `Bearer ${made!.token}` } });
    expect([401, 403], 'a tenant token never reads the control plane').toContain(tenant.statusCode);
    const anonymous = await app.inject({ method: 'GET', url: '/api/platform/audit' });
    expect(anonymous.statusCode).toBe(401);
  });
});
