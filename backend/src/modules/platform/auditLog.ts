import type pg from 'pg';

/**
 * The control-plane audit history, for the Super Admin's Audit Logs page.
 *
 * Read-only over `platform_audit_log`. The `before` / `after` images are NEVER returned: a row
 * carries only the NAMES of the top-level fields the decision changed (`changedFields`), which says
 * what was touched without exposing a value that might be personal or a secret. The IP and user
 * agent are returned because the brief asks for them; they are the audit's own record.
 *
 * There is no stored "result": an audit row is written in the same transaction as the decision, so
 * a row exists exactly when the action committed. The page says "Recorded", not a status it invents.
 *
 * Paging is keyset on (occurred_at, id) -- the table's own order -- so a page never skips or repeats
 * a row while new ones arrive, and the monthly partitions prune on the date range.
 */

export class AuditFilterInvalidError extends Error {
  readonly statusCode = 400;
  readonly code = 'audit_filter_invalid';
  constructor(message: string) {
    super(message);
    this.name = 'AuditFilterInvalidError';
  }
}

export const AUDIT_DEFAULT_LIMIT = 50;
export const AUDIT_MAX_LIMIT = 200;
const CHANGED_FIELDS_CAP = 20;

export interface AuditLogParams {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  /** Part of the actor's email, case-insensitive. */
  readonly actor?: string | undefined;
  /** Part of the action name, case-insensitive. */
  readonly action?: string | undefined;
  readonly targetType?: string | undefined;
  readonly tenantId?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

export interface AuditLogRow {
  readonly id: string;
  readonly occurredAt: string;
  readonly actorEmail: string;
  readonly actorRole: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string | null;
  readonly tenantId: string | null;
  readonly tenantName: string | null;
  readonly ip: string | null;
  readonly requestId: string;
  /** Names of the top-level fields the decision wrote; never their values. */
  readonly changedFields: readonly string[];
}

export interface AuditLogPage {
  readonly rows: readonly AuditLogRow[];
  /** Pass back as `cursor` for the next page; null when this was the last. */
  readonly next: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function instant(name: string, value: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new AuditFilterInvalidError(`${name} must be a date or a timestamp.`);
  return parsed;
}

/** `%` and `_` in a typed search are literal characters, not wildcards. */
export function likeContains(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export function encodeCursor(occurredAt: Date, id: string): string {
  return Buffer.from(`${occurredAt.toISOString()}|${id}`, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): { occurredAt: Date; id: string } {
  const [at, id, ...rest] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (at === undefined || id === undefined || rest.length > 0 || !UUID.test(id) || Number.isNaN(new Date(at).getTime())) {
    throw new AuditFilterInvalidError('cursor is not one this endpoint issued.');
  }
  return { occurredAt: new Date(at), id };
}

export async function listAuditLog(client: pg.ClientBase, params: AuditLogParams = {}): Promise<AuditLogPage> {
  const limit = Math.min(Math.max(Math.trunc(params.limit ?? AUDIT_DEFAULT_LIMIT), 1), AUDIT_MAX_LIMIT);
  const where: string[] = [];
  const args: unknown[] = [];
  const bind = (value: unknown): string => { args.push(value); return `$${args.length}`; };

  if (params.from !== undefined) where.push(`l.occurred_at >= ${bind(instant('from', params.from))}`);
  if (params.to !== undefined) where.push(`l.occurred_at < ${bind(instant('to', params.to))}`);
  if (params.actor !== undefined) where.push(`l.actor_email::text ILIKE ${bind(likeContains(params.actor))} ESCAPE '\\'`);
  if (params.action !== undefined) where.push(`l.action ILIKE ${bind(likeContains(params.action))} ESCAPE '\\'`);
  if (params.targetType !== undefined) where.push(`l.target_type = ${bind(params.targetType)}`);
  if (params.tenantId !== undefined) {
    if (!UUID.test(params.tenantId)) throw new AuditFilterInvalidError('tenant must be a tenant id.');
    where.push(`COALESCE(l.target_tenant_id, CASE WHEN l.target_type = 'tenant' AND l.target_id ~* '^[0-9a-f-]{36}$' THEN l.target_id::uuid END) = ${bind(params.tenantId)}`);
  }
  if (params.cursor !== undefined) {
    const at = decodeCursor(params.cursor);
    where.push(`(l.occurred_at, l.id) < (${bind(at.occurredAt)}, ${bind(at.id)})`);
  }

  const result = await client.query<{
    id: string; occurred_at: Date; actor_email: string; actor_role_key: string; action: string; target_type: string;
    target_id: string | null; tenant_id: string | null; tenant_name: string | null; ip: string | null;
    request_id: string; changed_fields: string[] | null;
  }>(
    `SELECT l.id, l.occurred_at, l.actor_email::text AS actor_email, l.actor_role_key, l.action, l.target_type, l.target_id,
            t.id AS tenant_id, t.name AS tenant_name, host(l.ip) AS ip, l.request_id,
            CASE WHEN jsonb_typeof(l.after) = 'object'
                 THEN ARRAY(SELECT k FROM jsonb_object_keys(l.after) AS k ORDER BY k LIMIT ${CHANGED_FIELDS_CAP}) END AS changed_fields
       FROM platform.platform_audit_log l
       LEFT JOIN platform.tenant t
         ON t.id = COALESCE(l.target_tenant_id, CASE WHEN l.target_type = 'tenant' AND l.target_id ~* '^[0-9a-f-]{36}$' THEN l.target_id::uuid END)
      ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
      ORDER BY l.occurred_at DESC, l.id DESC
      LIMIT ${bind(limit + 1)}`,
    args);

  const page = result.rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    rows: page.map((row) => ({
      id: row.id,
      occurredAt: row.occurred_at.toISOString(),
      actorEmail: row.actor_email,
      actorRole: row.actor_role_key,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      tenantId: row.tenant_id,
      tenantName: row.tenant_name,
      ip: row.ip,
      requestId: row.request_id,
      changedFields: row.changed_fields ?? [],
    })),
    next: result.rows.length > limit && last !== undefined ? encodeCursor(last.occurred_at, last.id) : null,
  };
}
