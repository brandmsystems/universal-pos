import type pg from 'pg';

/**
 * The recent decisions on the control plane, for the Super Admin's dashboard.
 *
 * Read-only over `platform_audit_log`, and deliberately a narrow projection: who,
 * what, which business and when. The `before` / `after` images, the IP and the user
 * agent stay in the log -- a feed on a dashboard is not the place to show them.
 */

export interface ActivityRow {
  readonly occurredAt: string;
  readonly actorEmail: string;
  readonly actorRole: string;
  readonly action: string;
  readonly targetType: string;
  readonly tenantId: string | null;
  readonly tenantName: string | null;
}

export const ACTIVITY_DEFAULT_LIMIT = 10;
export const ACTIVITY_MAX_LIMIT = 50;

export async function recentActivity(
  client: pg.ClientBase,
  params: { limit?: number | undefined } = {},
): Promise<readonly ActivityRow[]> {
  const requested = params.limit ?? ACTIVITY_DEFAULT_LIMIT;
  const limit = Math.min(Math.max(Math.trunc(requested), 1), ACTIVITY_MAX_LIMIT);
  const result = await client.query<{
    occurred_at: Date; actor_email: string; actor_role_key: string; action: string;
    target_type: string; target_tenant_id: string | null; tenant_name: string | null;
  }>(
    `WITH recent AS (
       SELECT l.id, l.occurred_at, l.actor_email::text AS actor_email, l.actor_role_key, l.action, l.target_type,
              -- A tenant-targeted decision names the tenant in target_id; other rows carry target_tenant_id.
              COALESCE(l.target_tenant_id,
                       CASE WHEN l.target_type = 'tenant' AND l.target_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                            THEN l.target_id::uuid END) AS tenant_id
         FROM platform.platform_audit_log l
        ORDER BY l.occurred_at DESC, l.id DESC
        LIMIT $1)
     SELECT r.occurred_at, r.actor_email, r.actor_role_key, r.action, r.target_type, r.tenant_id AS target_tenant_id,
            t.name AS tenant_name
       FROM recent r
       LEFT JOIN platform.tenant t ON t.id = r.tenant_id
      ORDER BY r.occurred_at DESC, r.id DESC`,
    [limit]);
  return result.rows.map((row) => ({
    occurredAt: row.occurred_at.toISOString(),
    actorEmail: row.actor_email,
    actorRole: row.actor_role_key,
    action: row.action,
    targetType: row.target_type,
    tenantId: row.target_tenant_id,
    tenantName: row.tenant_name,
  }));
}
