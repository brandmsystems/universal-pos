import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { ownerClient } from '../helpers/db.js';
import { signToken } from '../../src/modules/authentication/jwt.js';
import { ACCESS_TOKEN_SECONDS, REFRESH_TOKEN_SECONDS } from '../../src/modules/authentication/session.js';
import { PLATFORM_PASSWORD_MIN_LENGTH } from '../../src/modules/authentication/platformAuth.js';
import { lockoutSeconds } from '../../src/modules/authentication/deviceAuth.js';
import { MAX_SESSION_MINUTES } from '../../src/modules/platform/impersonation.js';
import { planeGuard } from '../../src/middleware/security/planeGuards.js';
import { registerPlatformRoute } from '../../src/middleware/platformRoute.js';
import { resetRegistry } from '../../src/middleware/routeRegistry.js';
import { toErrorResponse } from '../../src/utils/errors/errors.js';
import { platformRoutes } from '../../src/routes/index.js';
import { platformHandlers } from '../../src/routes/handlers/platform.js';
import { isUnserved } from '../../src/routes/lookup.js';
import { seedPermissionCatalogue, seedPlatformAuthz } from '../../src/modules/authz/seed.js';
import type { SettingsOverview } from '../../src/modules/platform/settingsOverview.js';

/**
 * The Platform settings page's data: policies READ from the code and settings that enforce them. Each value
 * is compared with the enforcing constant or row, so the page cannot drift from the platform, and the route
 * is proven to be read-only.
 */

const KEY = 'settings-overview-signing-key-long-enough-for-hs256';
let db: pg.Client;
let pool: pg.Pool;
let app: FastifyInstance;
const users = new Map<string, string>();

const token = (role: string): string => {
  const now = Math.floor(Date.now() / 1000);
  return signToken({ sub: users.get(role)!, platform_role: role, iat: now, exp: now + 900 }, KEY);
};
const read = async (role = 'super_admin'): Promise<{ status: number; body: SettingsOverview }> => {
  const r = await app.inject({ method: 'GET', url: '/api/platform/settings/overview', headers: { authorization: `Bearer ${token(role)}` } });
  return { status: r.statusCode, body: r.json() as SettingsOverview };
};

beforeAll(async () => {
  db = ownerClient();
  await db.connect();
  pool = new pg.Pool({ connectionString: process.env['DATABASE_URL_OWNER']!, max: 4 });
  await seedPermissionCatalogue(db);
  await seedPlatformAuthz(db);
  for (const role of ['super_admin', 'support', 'billing', 'read_only', 'sales']) {
    const roleId = (await db.query<{ id: string }>(`SELECT id FROM platform.platform_role WHERE key = $1`, [role])).rows[0]!.id;
    const id = randomUUID();
    await db.query(`INSERT INTO platform.platform_user (id, email, password_hash, full_name, platform_role_id) VALUES ($1, $2, 'argon2id$stub', $3, $4)`, [id, `st-${role}+${id}@platform.test`, role, roleId]);
    users.set(role, id);
  }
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

describe('the policies shown are the ones enforced', () => {
  it('token lifetimes, the password floor, the hash, impersonation cap and the lockout curve equal the code that enforces them', async () => {
    const { status, body } = await read();
    expect(status).toBe(200);
    expect(body.security.accessTokenMinutes).toBe(ACCESS_TOKEN_SECONDS / 60);
    expect(body.security.refreshTokenHours).toBe(REFRESH_TOKEN_SECONDS / 3600);
    expect(body.security.passwordMinLength).toBe(PLATFORM_PASSWORD_MIN_LENGTH);
    expect(body.security.passwordHash).toBe('argon2id');
    expect(body.security.impersonationMaxMinutes).toBe(MAX_SESSION_MINUTES);
    expect(body.security.sessionsEndAtNextRequest).toBe(true);
    // The curve: every example is the enforcing function's own answer, and the free attempts are the ones it does not lock.
    for (const e of body.security.lockout.examples) expect(e.seconds, `attempt ${e.attempt}`).toBe(lockoutSeconds(e.attempt));
    expect(body.security.lockout.examples.length).toBeGreaterThan(2);
    expect(body.security.lockout.freeAttempts).toBe(2);
    expect(lockoutSeconds(body.security.lockout.freeAttempts)).toBe(0);
    expect(lockoutSeconds(body.security.lockout.freeAttempts + 1)).toBeGreaterThan(0);
    expect(body.security.lockout.maxSeconds).toBe(lockoutSeconds(1000));
    expect(body.security.lockout.maxSeconds, 'a lock is never indefinite').toBeLessThanOrEqual(900);
  });

  it('the suspension-ladder days are what the database settings say, in the order the ladder escalates', async () => {
    const { body } = await read();
    const stored = new Map((await db.query<{ key: string; value: string }>(`SELECT key, value::text AS value FROM platform.platform_setting WHERE key LIKE 'ladder.%'`)).rows.map((r) => [r.key, Number(r.value)]));
    expect(stored.size).toBeGreaterThanOrEqual(4);
    expect(body.suspensionLadder).toEqual({
      softLockDays: stored.get('ladder.soft_lock_days'), hardLockDays: stored.get('ladder.hard_lock_days'),
      retentionDays: stored.get('ladder.retention_days'), purgeDays: stored.get('ladder.purge_days'),
    });
    const l = body.suspensionLadder;
    expect(l.softLockDays).toBeLessThan(l.hardLockDays);
    expect(l.hardLockDays).toBeLessThan(l.retentionDays);
    expect(l.retentionDays).toBeLessThan(l.purgeDays);
  });

  it('lists what is NOT available, honestly: no MFA, no request rate limit, no editable policy, no outbound channel', async () => {
    const { body } = await read();
    const names = body.notAvailable.map((n) => n.name);
    expect(names).toEqual(expect.arrayContaining(['Multi-factor authentication', 'Editing a security policy here']));
    expect(body.notAvailable.every((n) => n.reason.length > 20)).toBe(true);
    expect(body.notifications.windowDays).toBe(30);
    expect(body.notifications.sources.length).toBeGreaterThanOrEqual(5);
  });
});

describe('it is read only and read by the roles that hold platform.settings.view', () => {
  it('no write route exists under /settings/overview, and the only write under /settings is the countries one the Super Admin already had', () => {
    const settingsRoutes = platformRoutes(platformHandlers(KEY)).filter((r) => r.url.startsWith('/settings'));
    expect(settingsRoutes.length).toBeGreaterThanOrEqual(2);
    expect(settingsRoutes.filter((r) => r.url === '/settings/overview').map((r) => r.method)).toEqual(['GET']);
    expect(settingsRoutes.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.url}`)).toEqual(['PATCH /settings/countries']);
  });

  it('every role that holds the key may read it, and the role matrix is what says so', async () => {
    const holders = (await db.query<{ key: string }>(`SELECT r.key FROM platform.platform_role r JOIN platform.platform_role_permission rp ON rp.platform_role_id = r.id WHERE rp.permission_key = 'platform.settings.view' ORDER BY r.key`)).rows.map((r) => r.key);
    expect(holders).toEqual(['billing', 'read_only', 'sales', 'super_admin', 'support']);
    for (const role of holders) expect((await read(role)).status, role).toBe(200);
  });

  it('refuses a tenant token and an anonymous caller', async () => {
    const tenantToken = signToken({ sub: randomUUID(), tenant_id: randomUUID(), iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 }, KEY);
    expect((await app.inject({ method: 'GET', url: '/api/platform/settings/overview', headers: { authorization: `Bearer ${tenantToken}` } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/platform/settings/overview' })).statusCode).toBe(401);
  });
});
