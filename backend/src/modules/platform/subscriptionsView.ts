import type pg from 'pg';
import { BUSINESS_TYPES } from '@universalpos/shared';

/**
 * Read models for the Super Admin's Subscriptions screen and a business's detail view.
 *
 * Control-plane tables only (`tenant`, `subscription`, `plan`, `plan_version`, `tenant_module`,
 * `usage_counter`, `provisioning_request`). Usage is the daily aggregate the tenant plane pushes up
 * (`platform.usage_counter`); no order, bill or customer is read, and no `app.*` table is named.
 *
 * Every price shown is the SNAPSHOT: the plan version the subscription was sold on, never the plan's
 * latest price, so a later price change never rewrites a past subscription.
 */

export class SubscriptionFilterInvalidError extends Error {
  readonly statusCode = 400;
  readonly code = 'subscription_filter_invalid';
  constructor(message: string) {
    super(message);
    this.name = 'SubscriptionFilterInvalidError';
  }
}

export class TenantUnknownError extends Error {
  readonly statusCode = 404;
  readonly code = 'tenant_unknown';
  constructor() {
    super('no business has that id.');
    this.name = 'TenantUnknownError';
  }
}

export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'cancelled', 'expired'] as const;
export const SUBSCRIPTIONS_MAX = 200;
export const SUBSCRIPTIONS_DEFAULT = 50;

export interface SubscriptionRow {
  readonly subscriptionId: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly tenantSlug: string;
  readonly businessType: string;
  readonly tenantStatus: string;
  readonly status: string;
  readonly planKey: string;
  readonly planName: string;
  /** The plan itself is no longer sold (retired); the subscription keeps the version it was sold on. */
  readonly planRetired: boolean;
  readonly planVersion: number;
  readonly priceMinor: number;
  readonly currency: string;
  readonly billingPeriod: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly cancelAt: string | null;
  readonly cancelledAt: string | null;
  readonly createdAt: string;
  /** Whole days from now to the period end (negative when past). */
  readonly daysToPeriodEnd: number;
}

export interface SubscriptionFilters {
  readonly status?: string | undefined;
  readonly planKey?: string | undefined;
  readonly businessType?: string | undefined;
  /** Live subscriptions ending within this many days. */
  readonly endingWithinDays?: number | undefined;
  readonly limit?: number | undefined;
  /** A Salesperson's own book only. */
  readonly provisionedByPlatformUserId?: string | undefined;
}

const SELECT = `
  SELECT s.id, t.id AS tenant_id, t.name AS tenant_name, t.slug::text AS tenant_slug, t.business_type, t.status AS tenant_status,
         s.status, p.key AS plan_key, p.name AS plan_name, (p.status = 'retired') AS plan_retired, pv.version AS plan_version,
         pv.price_minor::text AS price_minor, pv.currency, pv.billing_period,
         s.current_period_start::text AS period_start, s.current_period_end::text AS period_end,
         s.cancel_at::text AS cancel_at, s.cancelled_at::text AS cancelled_at, s.created_at::text AS created_at,
         floor(extract(epoch FROM (s.current_period_end - now())) / 86400)::int AS days_to_end
    FROM platform.subscription s
    JOIN platform.tenant t ON t.id = s.tenant_id
    JOIN platform.plan_version pv ON pv.id = s.plan_version_id
    JOIN platform.plan p ON p.id = pv.plan_id`;

interface DbRow {
  id: string; tenant_id: string; tenant_name: string; tenant_slug: string; business_type: string; tenant_status: string;
  status: string; plan_key: string; plan_name: string; plan_retired: boolean; plan_version: number; price_minor: string;
  currency: string; billing_period: string; period_start: string; period_end: string; cancel_at: string | null;
  cancelled_at: string | null; created_at: string; days_to_end: number;
}
const shape = (r: DbRow): SubscriptionRow => ({
  subscriptionId: r.id, tenantId: r.tenant_id, tenantName: r.tenant_name, tenantSlug: r.tenant_slug, businessType: r.business_type,
  tenantStatus: r.tenant_status, status: r.status, planKey: r.plan_key, planName: r.plan_name, planRetired: r.plan_retired,
  planVersion: r.plan_version, priceMinor: Number(r.price_minor), currency: r.currency, billingPeriod: r.billing_period,
  periodStart: r.period_start, periodEnd: r.period_end, cancelAt: r.cancel_at, cancelledAt: r.cancelled_at, createdAt: r.created_at,
  daysToPeriodEnd: r.days_to_end,
});

export async function listSubscriptions(client: pg.ClientBase, f: SubscriptionFilters = {}): Promise<readonly SubscriptionRow[]> {
  if (f.status !== undefined && !(SUBSCRIPTION_STATUSES as readonly string[]).includes(f.status)) {
    throw new SubscriptionFilterInvalidError(`unknown status "${f.status}".`);
  }
  if (f.planKey !== undefined && !/^[a-z][a-z0-9_]*$/.test(f.planKey)) throw new SubscriptionFilterInvalidError('plan must be a plan key.');
  if (f.businessType !== undefined && !Object.prototype.hasOwnProperty.call(BUSINESS_TYPES, f.businessType)) {
    throw new SubscriptionFilterInvalidError(`unknown business type "${f.businessType}".`);
  }
  if (f.endingWithinDays !== undefined && (!Number.isInteger(f.endingWithinDays) || f.endingWithinDays < 1 || f.endingWithinDays > 365)) {
    throw new SubscriptionFilterInvalidError('endingWithinDays must be a whole number from 1 to 365.');
  }
  const limit = Math.min(Math.max(Math.trunc(f.limit ?? SUBSCRIPTIONS_DEFAULT), 1), SUBSCRIPTIONS_MAX);
  const result = await client.query<DbRow>(
    `${SELECT}
      WHERE ($1::text IS NULL OR s.status = $1)
        AND ($2::text IS NULL OR p.key = $2)
        AND ($3::text IS NULL OR t.business_type = $3)
        AND ($4::int IS NULL OR (s.status IN ('trialing', 'active', 'past_due')
                                 AND s.current_period_end >= now() AND s.current_period_end < now() + make_interval(days => $4::int)))
        AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM platform.provisioning_request pr
                                          WHERE pr.tenant_id = t.id AND pr.requested_by_platform_user_id = $5::uuid))
      ORDER BY s.current_period_end ASC, s.id
      LIMIT $6`,
    [f.status ?? null, f.planKey ?? null, f.businessType ?? null, f.endingWithinDays ?? null, f.provisionedByPlatformUserId ?? null, limit]);
  return result.rows.map(shape);
}

export interface TenantDetail {
  readonly tenantId: string;
  readonly name: string;
  readonly slug: string;
  readonly businessType: string;
  readonly status: string;
  readonly createdAt: string;
  /** Every module the business has ever had a row for, with whether it is on now. */
  readonly modules: readonly { readonly key: string; readonly enabled: boolean; readonly changedAt: string }[];
  /**
   * The latest daily aggregate per metric the tenant plane has pushed up; empty when none has arrived.
   * A `level` (branches, users, storage) is a standing figure as of that date; a `flow` (orders created) is
   * that one day's count, not a total, and is worded that way where it is shown.
   */
  readonly usage: readonly { readonly metric: string; readonly kind: string; readonly value: number; readonly asOf: string }[];
  /** Newest first, every one the business has had: live, cancelled and expired. */
  readonly subscriptions: readonly SubscriptionRow[];
}

/** One business as the control plane knows it. A Salesperson sees only one they provisioned. */
export async function tenantDetail(
  client: pg.ClientBase, tenantId: string, provisionedByPlatformUserId?: string,
): Promise<TenantDetail> {
  const tenant = await client.query<{ id: string; name: string; slug: string; business_type: string; status: string; created_at: string }>(
    `SELECT t.id, t.name, t.slug::text AS slug, t.business_type, t.status, t.created_at::text AS created_at
       FROM platform.tenant t
      WHERE t.id = $1
        AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM platform.provisioning_request pr
                                          WHERE pr.tenant_id = t.id AND pr.requested_by_platform_user_id = $2::uuid))`,
    [tenantId, provisionedByPlatformUserId ?? null]);
  const row = tenant.rows[0];
  // Not found and not yours are the same answer: a Salesperson cannot probe for another's businesses.
  if (!row) throw new TenantUnknownError();
  const [modules, usage, subs] = [
    await client.query<{ module_key: string; enabled: boolean; changed_at: string }>(
      `SELECT module_key, enabled, changed_at::text FROM platform.tenant_module WHERE tenant_id = $1 ORDER BY module_key`, [tenantId]),
    await client.query<{ metric: string; metric_kind: string; value: string; as_of_date: string }>(
      `SELECT DISTINCT ON (metric) metric, metric_kind, value::text, as_of_date::text
         FROM platform.usage_counter WHERE tenant_id = $1 ORDER BY metric, as_of_date DESC`, [tenantId]),
    await client.query<DbRow>(`${SELECT} WHERE t.id = $1 ORDER BY s.created_at DESC, s.id DESC`, [tenantId]),
  ];
  return {
    tenantId: row.id, name: row.name, slug: row.slug, businessType: row.business_type, status: row.status, createdAt: row.created_at,
    modules: modules.rows.map((m) => ({ key: m.module_key, enabled: m.enabled, changedAt: m.changed_at })),
    usage: usage.rows.map((u) => ({ metric: u.metric, kind: u.metric_kind, value: Number(u.value), asOf: u.as_of_date })),
    subscriptions: subs.rows.map(shape),
  };
}
