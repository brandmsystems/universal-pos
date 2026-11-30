import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { BUSINESS_CATEGORY_ICONS, BUSINESS_TYPES, BUSINESS_TYPE_KEYS, defaultModulesFor } from '@universalpos/shared';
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
import { ensureStandardPlans } from '../../src/modules/platform/planCatalogue.js';

/**
 * Business categories: the registry stays the one definition; the table holds only the Super Admin's
 * overrides. These run against the real routes and database, restoring every override they set
 * (the table is shared by the whole suite, so no test leaves a type switched off).
 */

const KEY = 'business-categories-signing-key-long-enough';
let db: pg.Client;
let pool: pg.Pool;
let app: FastifyInstance;
let adminId: string;
let proVersion: string;
const users = new Map<string, string>();

const token = (role: string): string => {
  const now = Math.floor(Date.now() / 1000);
  return signToken({ sub: users.get(role)!, platform_role: role, iat: now, exp: now + 900 }, KEY);
};
interface Res { status: number; body: unknown }
async function call(method: 'GET' | 'PATCH' | 'POST', url: string, role = 'super_admin', payload?: Record<string, unknown>): Promise<Res> {
  const response = await app.inject({
    method, url: `/api/platform${url}`,
    headers: { authorization: `Bearer ${token(role)}`, ...(payload === undefined ? {} : { 'content-type': 'application/json', 'idempotency-key': `idem-${randomUUID()}` }) },
    ...(payload === undefined ? {} : { payload: payload as never }),
  });
  return { status: response.statusCode, body: response.json() };
}
interface Category {
  key: string; label: string; status: string; icon: string; description: string; registryDescription: string; enabled: boolean;
  selectable: boolean; defaultModules: string[]; registryModules: string[]; modulesOverridden: boolean; businessCount: number;
}
const list = async (role = 'super_admin'): Promise<Category[]> => (await call('GET', '/business-categories', role)).body as Category[];
const reset = async (key: string): Promise<void> => { await db.query(`DELETE FROM platform.business_category WHERE business_type = $1`, [key]); };

beforeAll(async () => {
  db = ownerClient();
  await db.connect();
  pool = new pg.Pool({ connectionString: process.env['DATABASE_URL_OWNER']!, max: 6 });
  await seedPermissionCatalogue(db);
  await seedPlatformAuthz(db);
  await ensureStandardPlans(db, null);
  proVersion = (await db.query<{ id: string }>(
    `SELECT pv.id FROM platform.plan_version pv JOIN platform.plan p ON p.id = pv.plan_id WHERE p.key = 'pro' ORDER BY pv.version DESC LIMIT 1`)).rows[0]!.id;
  for (const role of ['super_admin', 'support', 'sales', 'billing', 'read_only']) {
    const roleId = (await db.query<{ id: string }>(`SELECT id FROM platform.platform_role WHERE key = $1`, [role])).rows[0]!.id;
    const id = randomUUID();
    await db.query(`INSERT INTO platform.platform_user (id, email, password_hash, full_name, platform_role_id) VALUES ($1, $2, 'argon2id$stub', $3, $4)`,
      [id, `cat-${role}+${id}@platform.test`, `Cat ${role}`, roleId]);
    users.set(role, id);
  }
  adminId = users.get('super_admin')!;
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
afterAll(async () => {
  for (const key of BUSINESS_TYPE_KEYS) await reset(key);
  await app?.close(); await pool?.end(); await db?.end();
});

const newTenant = (businessType: string, extra: Record<string, unknown> = {}): Promise<Res> => call('POST', '/tenants', 'super_admin', {
  slug: `cat-${randomUUID().slice(0, 8)}`, name: 'Category Probe', currency: 'INR', timezone: 'Asia/Kolkata',
  ownerEmail: `cat-${randomUUID()}@o.test`, ownerName: 'Owner', firstBranchName: 'Main', planVersionId: proVersion, taxJurisdiction: 'IN',
  businessType, ...extra,
});

describe('the list is the registry, with nothing invented', () => {
  it('lists every registry type once, with its honest status, and the 11 categories the platform intends to serve', async () => {
    const categories = await list();
    assertCheckedSet({ label: 'business categories', checked: categories.map((c) => c.key), minimum: 11,
      mustInclude: ['restaurant', 'optical', 'clothing', 'supermarket', 'mobile', 'salon', 'general_retail', 'gym', 'pharmacy', 'electronics', 'hardware'] });
    expect(categories.map((c) => c.key)).toEqual([...BUSINESS_TYPE_KEYS]);
    for (const c of categories) {
      expect(c.label).toBe(BUSINESS_TYPES[c.key as keyof typeof BUSINESS_TYPES].label);
      expect(c.status).toBe(BUSINESS_TYPES[c.key as keyof typeof BUSINESS_TYPES].status);
      expect(c.registryModules).toEqual([...defaultModulesFor(c.key)]);
    }
    const by = (key: string): Category => categories.find((c) => c.key === key)!;
    expect(by('restaurant').status).toBe('available');
    expect(by('general_retail').status).toBe('preview');
    for (const planned of ['optical', 'clothing', 'supermarket', 'mobile', 'salon', 'gym', 'pharmacy', 'electronics', 'hardware']) {
      expect(by(planned).status, planned).toBe('planned');
      expect(by(planned).selectable, `${planned}: planned is never selectable`).toBe(false);
      expect(by(planned).enabled).toBe(false);
    }
    expect(by('restaurant').selectable).toBe(true);
    expect(by('general_retail').selectable).toBe(true);
    expect(by('restaurant').businessCount).toBeGreaterThan(0);
  });

  it('every read role may list it (the create wizard needs it), and no tenant token may', async () => {
    for (const role of ['super_admin', 'support', 'billing', 'read_only', 'sales']) expect((await call('GET', '/business-categories', role)).status, role).toBe(200);
    const tenantToken = signToken({ sub: randomUUID(), tenant_id: randomUUID(), iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 }, KEY);
    const tenant = await app.inject({ method: 'GET', url: '/api/platform/business-categories', headers: { authorization: `Bearer ${tenantToken}` } });
    expect(tenant.statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/platform/business-categories' })).statusCode).toBe(401);
  });
});

describe('changing a category', () => {
  it('overrides the description and icon, shows them, and returning to null restores the registry\'s', async () => {
    try {
      const changed = await call('PATCH', '/business-categories/general_retail', 'super_admin', { description: '  Any shop that sells things.  ', icon: 'shopping-cart' });
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
      const c = (changed.body as Category);
      expect(c).toMatchObject({ description: 'Any shop that sells things.', icon: 'shopping-cart', registryDescription: BUSINESS_TYPES.general_retail.description });
      expect((await list()).find((x) => x.key === 'general_retail')!.icon).toBe('shopping-cart');
      const back = (await call('PATCH', '/business-categories/general_retail', 'super_admin', { description: null, icon: null })).body as Category;
      expect(back.description).toBe(BUSINESS_TYPES.general_retail.description);
      expect(back.icon).toBe(BUSINESS_TYPES.general_retail.icon);
    } finally { await reset('general_retail'); }
  });

  it('overrides the starting modules, always with the till, only with known keys, and null returns to the registry list', async () => {
    try {
      const ok = (await call('PATCH', '/business-categories/general_retail', 'super_admin', { defaultModules: ['pos', 'products'] })).body as Category;
      expect(ok.defaultModules).toEqual(['pos', 'products']);
      expect(ok.modulesOverridden).toBe(true);
      expect(ok.registryModules).toEqual([...defaultModulesFor('general_retail')]);
      for (const bad of [['products'], ['pos', 'telepathy'], 'pos', [5]]) {
        const refused = await call('PATCH', '/business-categories/general_retail', 'super_admin', { defaultModules: bad });
        expect(refused.status, JSON.stringify(bad)).toBe(400);
        expect(JSON.stringify(refused.body)).toContain('tenant_modules_invalid');
      }
      const back = (await call('PATCH', '/business-categories/general_retail', 'super_admin', { defaultModules: null })).body as Category;
      expect(back.modulesOverridden).toBe(false);
      expect(back.defaultModules).toEqual([...defaultModulesFor('general_retail')]);
    } finally { await reset('general_retail'); }
  });

  it('refuses a bad icon, an over-long description, an unknown type and an empty change, each with its named code', async () => {
    const bad = async (url: string, payload: Record<string, unknown>, status: number, code: string): Promise<void> => {
      const r = await call('PATCH', url, 'super_admin', payload);
      expect(r.status, JSON.stringify(payload)).toBe(status);
      expect(JSON.stringify(r.body)).toContain(code);
    };
    expect(BUSINESS_CATEGORY_ICONS).not.toContain('skull');
    await bad('/business-categories/restaurant', { icon: 'skull' }, 400, 'business_category_invalid');
    await bad('/business-categories/restaurant', { description: 'x'.repeat(501) }, 400, 'business_category_invalid');
    await bad('/business-categories/restaurant', { description: 5 }, 400, 'business_category_invalid');
    await bad('/business-categories/restaurant', { enabled: 'yes' }, 400, 'business_category_invalid');
    await bad('/business-categories/restaurant', {}, 400, 'business_category_invalid');
    await bad('/business-categories/spaceship', { enabled: false }, 404, 'business_category_unknown');
    await bad('/business-categories/constructor', { enabled: false }, 404, 'business_category_unknown');
    expect((await db.query(`SELECT 1 FROM platform.business_category WHERE business_type = 'restaurant'`)).rowCount, 'a refusal writes nothing').toBe(0);
  });

  it('a planned type cannot be enabled, whatever is sent (Optical stays planned)', async () => {
    for (const key of ['optical', 'gym', 'pharmacy']) {
      const r = await call('PATCH', `/business-categories/${key}`, 'super_admin', { enabled: true });
      expect(r.status, key).toBe(400);
      expect(JSON.stringify(r.body)).toContain('planned');
      expect((await list()).find((c) => c.key === key)!.selectable, key).toBe(false);
    }
    // And a stored enabled=true row (written behind the API's back) still does not make it selectable.
    try {
      await db.query(`INSERT INTO platform.business_category (business_type, enabled) VALUES ('optical', true)`);
      const optical = (await list()).find((c) => c.key === 'optical')!;
      expect(optical.enabled).toBe(false);
      expect(optical.selectable).toBe(false);
      expect((await newTenant('optical')).status, 'and creating one is refused').toBe(400);
    } finally { await reset('optical'); }
  });

  it('only a role with platform.settings.edit may change it; every other role is refused and nothing is written', async () => {
    for (const role of ['support', 'billing', 'read_only', 'sales']) {
      expect((await call('PATCH', '/business-categories/restaurant', role, { description: 'hijacked' })).status, role).toBe(403);
    }
    expect((await db.query(`SELECT 1 FROM platform.business_category WHERE business_type = 'restaurant'`)).rowCount).toBe(0);
    const holders = (await db.query<{ key: string }>(
      `SELECT r.key FROM platform.platform_role r JOIN platform.platform_role_permission rp ON rp.platform_role_id = r.id WHERE rp.permission_key = 'platform.settings.edit'`)).rows.map((r) => r.key);
    expect(holders).toEqual(['super_admin']);
  });

  it('is audited, naming the type and who changed it', async () => {
    try {
      await call('PATCH', '/business-categories/general_retail', 'super_admin', { description: 'audited change' });
      const audit = await db.query<{ target_type: string; actor_platform_user_id: string }>(
        `SELECT target_type, actor_platform_user_id FROM platform.platform_audit_log WHERE action = 'business_category.changed' AND target_id = 'general_retail' ORDER BY occurred_at DESC LIMIT 1`);
      expect(audit.rows[0]).toMatchObject({ target_type: 'business_category', actor_platform_user_id: adminId });
      const stored = await db.query<{ updated_by_platform_user_id: string }>(`SELECT updated_by_platform_user_id FROM platform.business_category WHERE business_type = 'general_retail'`);
      expect(stored.rows[0]!.updated_by_platform_user_id).toBe(adminId);
    } finally { await reset('general_retail'); }
  });
});

describe('switching a type off affects NEW businesses only', () => {
  it('refuses to create a business as a switched-off type, keeps existing ones, and creation works again when it is switched back on', async () => {
    const before = await newTenant('general_retail');
    expect(before.status, JSON.stringify(before.body)).toBe(200);
    const existing = (before.body as { tenantId: string }).tenantId;
    try {
      const off = await call('PATCH', '/business-categories/general_retail', 'super_admin', { enabled: false });
      expect(off.status, JSON.stringify(off.body)).toBe(200);
      expect((off.body as Category).selectable).toBe(false);
      expect((off.body as Category).businessCount, 'the existing business is still counted').toBeGreaterThan(0);
      const refused = await newTenant('general_retail');
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain('business_type_unavailable');
      expect(JSON.stringify(refused.body)).toContain('switched off');
      // The existing business is untouched and still edits normally.
      const stillThere = await db.query<{ business_type: string; status: string }>(`SELECT business_type, status FROM platform.tenant WHERE id = $1`, [existing]);
      expect(stillThere.rows[0]).toEqual({ business_type: 'general_retail', status: 'active' });
      const edit = await call('PATCH', `/tenants/${existing}`, 'super_admin', { name: 'Renamed While Off' });
      expect(edit.status, JSON.stringify(edit.body)).toBe(200);
      // Switching an ordinary restaurant TO the switched-off type is also a new selection.
      const restaurant = (await newTenant('restaurant')).body as { tenantId: string };
      const switched = await call('PATCH', `/tenants/${restaurant.tenantId}`, 'super_admin', { businessType: 'general_retail' });
      expect(switched.status).toBe(400);
      expect(JSON.stringify(switched.body)).toContain('business_type_unavailable');
      await call('PATCH', '/business-categories/general_retail', 'super_admin', { enabled: true });
      expect((await newTenant('general_retail')).status).toBe(200);
    } finally { await reset('general_retail'); }
  });

  it('the last available type cannot be switched off', async () => {
    try {
      expect((await call('PATCH', '/business-categories/general_retail', 'super_admin', { enabled: false })).status).toBe(200);
      const last = await call('PATCH', '/business-categories/restaurant', 'super_admin', { enabled: false });
      expect(last.status).toBe(400);
      expect(JSON.stringify(last.body)).toContain('at least one business type must stay available');
      expect((await list()).find((c) => c.key === 'restaurant')!.selectable).toBe(true);
    } finally { await reset('general_retail'); await reset('restaurant'); }
  });
});

describe('the starting modules follow the Super Admin\'s list for NEW businesses only', () => {
  it('a new business starts with the overridden modules, an explicit wizard choice still wins, and an existing business is untouched', async () => {
    const enabledOf = async (tenantId: string): Promise<string[]> => (await db.query<{ module_key: string }>(
      `SELECT module_key FROM platform.tenant_module WHERE tenant_id = $1 AND enabled ORDER BY module_key`, [tenantId])).rows.map((r) => r.module_key);
    const existing = (await newTenant('general_retail')).body as { tenantId: string };
    const existingModules = await enabledOf(existing.tenantId);
    expect(existingModules).toEqual([...defaultModulesFor('general_retail')].sort());
    try {
      await call('PATCH', '/business-categories/general_retail', 'super_admin', { defaultModules: ['pos', 'products'] });
      const fresh = (await newTenant('general_retail')).body as { tenantId: string };
      expect(await enabledOf(fresh.tenantId)).toEqual(['pos', 'products']);
      const chosen = (await newTenant('general_retail', { modules: ['pos', 'inventory'] })).body as { tenantId: string };
      expect(await enabledOf(chosen.tenantId), 'an explicit choice is not overridden').toEqual(['inventory', 'pos']);
      expect(await enabledOf(existing.tenantId), 'an existing business keeps what it had').toEqual(existingModules);
    } finally { await reset('general_retail'); }
  });
});

describe('the schema', () => {
  it('has a business-type CHECK equal to the registry, now including the four planned categories', async () => {
    const def = (await db.query<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'tenant_business_type_known'`)).rows[0]!.def;
    const listed = [...def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]!).sort();
    expect(listed).toEqual([...BUSINESS_TYPE_KEYS].sort());
    for (const key of ['gym', 'pharmacy', 'electronics', 'hardware']) expect(listed).toContain(key);
  });

  it('refuses a malformed category row: a key that is not a type shape, a module list without the till, an over-long description', async () => {
    for (const sql of [
      `INSERT INTO platform.business_category (business_type) VALUES ('Not A Key')`,
      `INSERT INTO platform.business_category (business_type, default_modules) VALUES ('hardware', ARRAY['products'])`,
      `INSERT INTO platform.business_category (business_type, description) VALUES ('hardware', repeat('x', 501))`,
      `INSERT INTO platform.business_category (business_type, icon) VALUES ('hardware', 'BAD ICON')`,
    ]) {
      await expect(db.query(sql), sql).rejects.toThrow();
    }
  });
});
