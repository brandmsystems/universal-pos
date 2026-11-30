import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { ownerClient } from '../helpers/db.js';
import { signToken, verifyToken } from '../../src/modules/authentication/jwt.js';
import { hashSecret } from '../../src/modules/authentication/deviceAuth.js';
import { issuePlatformSession } from '../../src/modules/authentication/session.js';
import { planeGuard } from '../../src/middleware/security/planeGuards.js';
import { registerPlatformRoute } from '../../src/middleware/platformRoute.js';
import { registerPublicRoute } from '../../src/middleware/publicRoute.js';
import { resetRegistry } from '../../src/middleware/routeRegistry.js';
import { toErrorResponse } from '../../src/utils/errors/errors.js';
import { allRoutes, platformRoutes } from '../../src/routes/index.js';
import { authHandlers } from '../../src/routes/handlers/auth.js';
import { platformHandlers } from '../../src/routes/handlers/platform.js';
import { isUnserved } from '../../src/routes/lookup.js';
import { seedPermissionCatalogue, seedPlatformAuthz } from '../../src/modules/authz/seed.js';
import { PLATFORM_ROLES } from '../../src/modules/authz/platformRoles.js';
import {
  PlatformLastSuperAdminError, changePlatformUserRole,
} from '../../src/modules/platform/staff.js';

/**
 * Phase 2, platform users: the directory fields, role changes, ending a person's sessions, their
 * login activity and what a role lets them do. Every check is against the real routes and the
 * real database; the permission cases use the real role matrix.
 */

const KEY = 'platform-users-signing-key-long-enough-for-hs256';
const PASSWORD = 'a-long-enough-platform-password';

let db: pg.Client;
let pool: pg.Pool;
let app: FastifyInstance;
let adminId: string;

const token = (id: string, role: string, issuedSecondsAgo = 0): string => {
  const now = Math.floor(Date.now() / 1000) - issuedSecondsAgo;
  return signToken({ sub: id, platform_role: role, iat: now, exp: now + 900 }, KEY);
};

async function user(role: string, label = role): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  const email = `${label}-${id.slice(0, 8)}@platform.test`;
  const roleId = (await db.query<{ id: string }>(`SELECT id FROM platform.platform_role WHERE key = $1`, [role])).rows[0]!.id;
  await db.query(
    `INSERT INTO platform.platform_user (id, email, password_hash, full_name, platform_role_id)
     VALUES ($1, $2, $3, $4, $5)`, [id, email, await hashSecret(PASSWORD), `U ${label}`, roleId]);
  return { id, email };
}

interface Res { status: number; body: Record<string, unknown> }
async function call(method: 'GET' | 'POST' | 'PATCH', url: string, as: { id: string; role: string; issuedSecondsAgo?: number },
  payload?: Record<string, unknown>): Promise<Res> {
  const response = await app.inject({
    method, url: `/api/platform${url}`,
    headers: { authorization: `Bearer ${token(as.id, as.role, as.issuedSecondsAgo ?? 0)}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(payload === undefined ? {} : { payload: payload as never }),
  });
  return { status: response.statusCode, body: response.json() as Record<string, unknown> };
}
const asAdmin = (): { id: string; role: string } => ({ id: adminId, role: 'super_admin' });
const publicPost = async (url: string, payload: Record<string, unknown>): Promise<Res> => {
  const response = await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: payload as never });
  return { status: response.statusCode, body: response.json() as Record<string, unknown> };
};
const created = async (payload: Record<string, unknown>): Promise<Res> =>
  call('POST', '/users', asAdmin(), { email: `new-${randomUUID().slice(0, 8)}@platform.test`, fullName: 'New Person', roleKey: 'support', ...payload });

beforeAll(async () => {
  db = ownerClient();
  await db.connect();
  pool = new pg.Pool({ connectionString: process.env['DATABASE_URL_OWNER']!, max: 6 });
  await seedPermissionCatalogue(db);
  await seedPlatformAuthz(db);
  adminId = (await user('super_admin', 'admin')).id;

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
  for (const route of allRoutes(authHandlers(KEY) as never).filter((r) => r.plane === 'public')) {
    registerPublicRoute(app, { pool }, route);
  }
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await db?.end();
});

describe('creating a person: staff number, joining date, and a password nobody had to invent', () => {
  it('stores the directory fields and lists them', async () => {
    const code = `EMP-${randomUUID().slice(0, 6)}`;
    const made = await created({ employeeCode: code, joinedOn: '2025-04-01', phone: '+91 98765 43210', password: 'a-typed-password-12' });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body['generatedPassword'], 'a typed password is never echoed back').toBeUndefined();
    const listed = (await call('GET', '/users', asAdmin())).body as unknown as Array<Record<string, unknown>>;
    const row = listed.find((u) => u['platformUserId'] === made.body['platformUserId'])!;
    expect(row['employeeCode']).toBe(code);
    expect(row['joinedOn']).toBe('2025-04-01');
    expect(row['phone']).toBe('+91 98765 43210');
    expect(row['sessionsRevokedAt']).toBeNull();
  });

  it('with no password the SERVER makes one, returns it once, and it signs in; it is never in the audit log', async () => {
    const made = await created({});
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const password = made.body['generatedPassword'] as string;
    expect(password.length).toBeGreaterThanOrEqual(12);
    const login = await publicPost('/api/auth/platform/login', { email: made.body['email'], password });
    expect(login.status, JSON.stringify(login.body)).toBe(200);
    expect(verifyToken(login.body['accessToken'] as string, KEY)['sub']).toBe(made.body['platformUserId']);
    const audit = await db.query<{ after: unknown; before: unknown }>(
      `SELECT before, after FROM platform.platform_audit_log WHERE action = 'platform_user.created' AND actor_platform_user_id = $1 ORDER BY occurred_at DESC LIMIT 5`, [adminId]);
    expect(audit.rows.length, 'creation is audited').toBeGreaterThan(0);
    expect(JSON.stringify(audit.rows)).not.toContain(password);
    // Two creations never share a generated password.
    const second = await created({});
    expect(second.body['generatedPassword']).not.toBe(password);
  });

  it('refuses a duplicate staff number whatever its case, and a malformed number or date', async () => {
    const code = `Dup-${randomUUID().slice(0, 6)}`;
    expect((await created({ employeeCode: code })).status).toBe(200);
    const clash = await created({ employeeCode: code.toUpperCase() });
    expect(clash.status, 'unique case-insensitively').toBe(409);
    for (const bad of [{ employeeCode: 'has space' }, { employeeCode: '-leading' }, { employeeCode: 'x'.repeat(31) },
      { joinedOn: '2025-13-40' }, { joinedOn: 'yesterday' }, { joinedOn: '2999-01-01' }, { joinedOn: 5 }]) {
      const result = await created(bad);
      expect(result.status, JSON.stringify(bad)).toBe(400);
      expect(result.body['error']).toBe('platform_user_edit_invalid');
    }
    const short = await created({ password: 'short' });
    expect(short.status).toBe(400);
  });

  it('edits and clears the fields', async () => {
    const made = await created({ employeeCode: `ED-${randomUUID().slice(0, 6)}`, joinedOn: '2025-01-01' });
    const id = made.body['platformUserId'] as string;
    const edit = await call('PATCH', `/users/${id}`, asAdmin(), { employeeCode: 'NEW-1', joinedOn: '2025-02-02' });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(edit.body).toMatchObject({ employeeCode: 'NEW-1', joinedOn: '2025-02-02' });
    const cleared = await call('PATCH', `/users/${id}`, asAdmin(), { employeeCode: '', joinedOn: '' });
    expect(cleared.body).toMatchObject({ employeeCode: null, joinedOn: null });
    const nothing = await call('PATCH', `/users/${id}`, asAdmin(), {});
    expect(nothing.status).toBe(400);
  });
});

describe('who a person is and what their role lets them do', () => {
  it('GET /users/:id lists the role\'s responsibilities by name, and nothing the role lacks', async () => {
    const support = await user('support');
    const detail = await call('GET', `/users/${support.id}`, asAdmin());
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    const keys = (detail.body['responsibilities'] as Array<{ key: string; name: string }>).map((r) => r.key);
    const roleKeys = PLATFORM_ROLES.find((r) => r.key === 'support')!.permissions as readonly string[];
    expect(keys.sort(), 'exactly the role\'s keys').toEqual([...roleKeys].sort());
    expect(keys).toContain('platform.audit.view');
    expect(keys).not.toContain('platform.user.create');
    expect((detail.body['responsibilities'] as Array<{ name: string }>).every((r) => r.name.length > 0)).toBe(true);
    expect((await call('GET', `/users/${randomUUID()}`, asAdmin())).status).toBe(404);
  });

  it('only a role holding platform.user.view may read the directory: support and sales may not', async () => {
    const support = await user('support');
    const sales = await user('sales');
    const target = await user('read_only');
    for (const who of [{ id: support.id, role: 'support' }, { id: sales.id, role: 'sales' }]) {
      expect((await call('GET', `/users/${target.id}`, who)).status, who.role).toBe(403);
      expect((await call('GET', `/users/${target.id}/activity`, who)).status, who.role).toBe(403);
    }
  });
});

describe('changing a role', () => {
  it('moves the person, reports the previous role, and ends their old sessions at once', async () => {
    const person = await user('support');
    const before = await call('GET', '/me', { id: person.id, role: 'support' });
    expect(before.status).toBe(200);
    const changed = await call('POST', `/users/${person.id}/role`, asAdmin(), { roleKey: 'billing' });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body).toMatchObject({ roleKey: 'billing', previousRoleKey: 'support' });
    const row = await db.query<{ key: string; revoked: string | null }>(
      `SELECT r.key, u.sessions_revoked_at::text AS revoked FROM platform.platform_user u JOIN platform.platform_role r ON r.id = u.platform_role_id WHERE u.id = $1`, [person.id]);
    expect(row.rows[0]!.key).toBe('billing');
    expect(row.rows[0]!.revoked, 'a token carries its role, so the old sessions end').not.toBeNull();
    // A token issued a minute ago (with the old role) is refused; one issued now is not.
    expect((await call('GET', '/me', { id: person.id, role: 'support', issuedSecondsAgo: 60 })).status).toBe(403);
    expect((await call('GET', '/me', { id: person.id, role: 'billing' })).status).toBe(200);
    const audit = await db.query(`SELECT 1 FROM platform.platform_audit_log WHERE action = 'platform_user.role_changed' AND target_id = $1`, [person.id]);
    expect(audit.rowCount).toBe(1);
  });

  it('refuses an unknown role, changing your own role, and every role without platform.role.assign', async () => {
    const person = await user('read_only');
    const unknown = await call('POST', `/users/${person.id}/role`, asAdmin(), { roleKey: 'emperor' });
    expect(unknown.status).toBe(422);
    expect(unknown.body['error']).toBe('platform_role_unknown');
    const self = await call('POST', `/users/${adminId}/role`, asAdmin(), { roleKey: 'support' });
    expect(self.status).toBe(409);
    expect(self.body['error']).toBe('platform_self_status_change');
    const holders = (await db.query<{ key: string }>(
      `SELECT r.key FROM platform.platform_role r JOIN platform.platform_role_permission rp ON rp.platform_role_id = r.id WHERE rp.permission_key = 'platform.role.assign'`)).rows.map((r) => r.key);
    expect(holders, 'only the Super Admin assigns roles').toEqual(['super_admin']);
    for (const role of ['support', 'billing', 'sales', 'read_only']) {
      const who = await user(role);
      expect((await call('POST', `/users/${person.id}/role`, { id: who.id, role }, { roleKey: 'support' })).status, role).toBe(403);
    }
  });

  it('the last active Super Admin cannot be demoted (checked in a transaction that is rolled back)', async () => {
    const a = await user('super_admin', 'last-a');
    const actor = await user('super_admin', 'last-actor');
    await db.query('BEGIN');
    try {
      // Inside this transaction only `a` and `actor` are active Super Admins; demoting `a` leaves `actor`.
      await db.query(`UPDATE platform.platform_user SET status = 'disabled'
                       WHERE platform_role_id = (SELECT id FROM platform.platform_role WHERE key = 'super_admin') AND id NOT IN ($1, $2)`, [a.id, actor.id]);
      const ok = await changePlatformUserRole(db, { platformUserId: a.id, roleKey: 'support', actorId: actor.id, actorRoleKey: 'super_admin' });
      expect(ok.previousRoleKey).toBe('super_admin');
      // Now `actor` is the only one left; a third, ACTIVE super admin demoting them must be refused.
      const third = await user('super_admin', 'last-third');
      await db.query(`UPDATE platform.platform_user SET status = 'disabled' WHERE id = $1`, [third.id]);
      await db.query(`UPDATE platform.platform_user SET status = 'active' WHERE id = $1`, [a.id]); // a is now support; irrelevant
      await expect(changePlatformUserRole(db, { platformUserId: actor.id, roleKey: 'support', actorId: third.id, actorRoleKey: 'super_admin' }))
        .rejects.toBeInstanceOf(PlatformLastSuperAdminError);
    } finally {
      await db.query('ROLLBACK');
    }
  });
});

describe('ending a person\'s sessions', () => {
  it('refuses their existing access tokens on the next request, and lets them sign in again', async () => {
    const person = await user('support');
    expect((await call('GET', '/me', { id: person.id, role: 'support', issuedSecondsAgo: 120 })).status).toBe(200);
    const revoked = await call('POST', `/users/${person.id}/sessions/revoke`, asAdmin());
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    expect(revoked.body['sessionsRevokedAt']).toBeTruthy();
    expect((await call('GET', '/me', { id: person.id, role: 'support', issuedSecondsAgo: 120 })).status, 'old token refused').toBe(403);
    const login = await publicPost('/api/auth/platform/login', { email: person.email, password: PASSWORD });
    expect(login.status, 'they can sign in again').toBe(200);
    const fresh = await app.inject({ method: 'GET', url: '/api/platform/me', headers: { authorization: `Bearer ${login.body['accessToken'] as string}` } });
    expect(fresh.statusCode, 'and the new token works').toBe(200);
  });

  it('refuses an old REFRESH token too, so a revoked session cannot renew itself', async () => {
    const person = await user('support');
    const old = issuePlatformSession({ platformUserId: person.id, roleKey: 'support' }, KEY, Date.now() - 120_000);
    expect((await publicPost('/api/auth/platform/refresh', { refreshToken: old.refreshToken })).status, 'before').toBe(200);
    await call('POST', `/users/${person.id}/sessions/revoke`, asAdmin());
    expect((await publicPost('/api/auth/platform/refresh', { refreshToken: old.refreshToken })).status, 'after').toBe(401);
    const renewed = issuePlatformSession({ platformUserId: person.id, roleKey: 'support' }, KEY);
    expect((await publicPost('/api/auth/platform/refresh', { refreshToken: renewed.refreshToken })).status, 'a token issued after is fine').toBe(200);
  });

  it('cannot be used on yourself, needs platform.user.suspend, and is audited', async () => {
    const person = await user('read_only');
    const self = await call('POST', `/users/${adminId}/sessions/revoke`, asAdmin());
    expect(self.status).toBe(409);
    const support = await user('support');
    expect((await call('POST', `/users/${person.id}/sessions/revoke`, { id: support.id, role: 'support' })).status).toBe(403);
    await call('POST', `/users/${person.id}/sessions/revoke`, asAdmin());
    const audit = await db.query(`SELECT 1 FROM platform.platform_audit_log WHERE action = 'platform_user.sessions_revoked' AND target_id = $1`, [person.id]);
    expect(audit.rowCount).toBe(1);
  });
});

describe('login activity', () => {
  it('lists a person\'s sign-in attempts newest first, with outcome and reason, from the security telemetry', async () => {
    const person = await user('support');
    expect((await publicPost('/api/auth/platform/login', { email: person.email, password: 'wrong-password-entirely' })).status).toBe(401);
    expect((await publicPost('/api/auth/platform/login', { email: person.email, password: PASSWORD })).status).toBe(200);
    const activity = await call('GET', `/users/${person.id}/activity`, asAdmin());
    expect(activity.status, JSON.stringify(activity.body)).toBe(200);
    const rows = activity.body as unknown as Array<{ outcome: string; reason: string | null; method: string; occurredAt: string }>;
    expect(rows.length).toBe(2);
    // The two attempts are milliseconds apart, so the test asserts the relationship the endpoint guarantees
    // (ordered newest first by time) and what each row says, not which of the two stamps is larger.
    const stamps = rows.map((r) => new Date(r.occurredAt).getTime());
    expect(stamps).toEqual([...stamps].sort((a, b) => b - a));
    expect(rows.map((r) => r.outcome).sort()).toEqual(['rejected', 'success']);
    expect(rows.find((r) => r.outcome === 'success')!.reason).toBeNull();
    expect(rows.find((r) => r.outcome === 'rejected')!.reason, 'a rejection says why').toBe('credential_invalid');
    expect(rows.every((r) => r.method === 'password')).toBe(true);
    expect((await call('GET', `/users/${randomUUID()}/activity`, asAdmin())).status).toBe(404);
  });

  it('shows only that person\'s attempts, never another\'s', async () => {
    const a = await user('support', 'act-a');
    const b = await user('support', 'act-b');
    await publicPost('/api/auth/platform/login', { email: a.email, password: PASSWORD });
    const forB = (await call('GET', `/users/${b.id}/activity`, asAdmin())).body as unknown as unknown[];
    expect(forB).toEqual([]);
  });
});
