import type pg from 'pg';
import { BUSINESS_TYPES } from '@universalpos/shared';

/**
 * Platform analytics for the Super Admin dashboard: counts and money read from the CONTROL PLANE'S OWN
 * tables (`tenant`, `subscription`, `plan`, `platform_user`, `invoice`, `gateway_payment`).
 *
 * ###########################################################################
 * NO TENANT DATA. The control plane never reads orders, bills or customers; this file touches no
 * `app.*` table, and a gate over the imports holds it to that. Nothing is estimated: a figure is a
 * count or a sum of rows that exist, and "no invoices" is reported as an empty list, never as zeros.
 *
 * Not computed on purpose: monthly recurring revenue. A subscription's plan price is a list price,
 * not billing data, and an invoice covers a period of any length; turning either into a monthly figure
 * would be an invention. The page shows what was invoiced and what was collected, which are facts.
 * ###########################################################################
 *
 * Filters: `businessType`, `status` (the tenant's lifecycle status) and `planKey` (its current
 * subscription's plan) choose WHICH BUSINESSES are counted. `from`/`to` choose the registration months
 * shown and the invoices (by issue date) summed; they do not hide a business from the current totals.
 */

export class AnalyticsFilterInvalidError extends Error {
  readonly statusCode = 400;
  readonly code = 'analytics_filter_invalid';
  constructor(message: string) {
    super(message);
    this.name = 'AnalyticsFilterInvalidError';
  }
}

export const TENANT_STATUSES = [
  'active', 'past_due', 'soft_lock', 'hard_lock', 'retention', 'purge_pending', 'purged', 'deactivated',
] as const;

/** Registration months returned at most (a range wider than this is refused, not silently cut). */
export const MAX_RANGE_MONTHS = 36;
const DEFAULT_RANGE_MONTHS = 12;

export interface AnalyticsParams {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly businessType?: string | undefined;
  readonly status?: string | undefined;
  readonly planKey?: string | undefined;
}

export interface Count { readonly key: string; readonly count: number }
export interface MoneyByCurrency {
  readonly currency: string;
  /** Sum of issued and paid invoices (void excluded). */
  readonly invoicedMinor: number;
  /** Captured gateway payments against those invoices. */
  readonly collectedMinor: number;
  /** Issued and not yet paid in full. */
  readonly outstandingMinor: number;
  /** The part of `outstandingMinor` past its due date. */
  readonly overdueMinor: number;
  readonly invoices: number;
}

export interface PlatformOverview {
  readonly generatedAt: string;
  readonly range: { readonly from: string; readonly to: string };
  readonly tenants: {
    readonly total: number;
    readonly byStatus: readonly Count[];
    readonly byBusinessType: readonly Count[];
    /** Every month in the range, zero included: the tenants table is fully known, so zero is real here. */
    readonly registrationsByMonth: readonly Count[];
  };
  readonly platformUsers: { readonly total: number; readonly active: number; readonly byRole: readonly Count[] };
  readonly subscriptions: {
    /** Each business's NEWEST subscription. */
    readonly byStatus: readonly Count[];
    readonly byPlan: readonly Count[];
    readonly withoutSubscription: number;
    /** Trialing or active subscriptions whose current period ends soon. */
    readonly renewalsWithin7Days: number;
    readonly renewalsWithin30Days: number;
    /** Newest subscription is expired: a renewal that did not happen. */
    readonly lapsed: number;
  };
  /** Empty when no invoice exists in scope: "nothing billed yet", not zero rupees. */
  readonly billing: readonly MoneyByCurrency[];
}


function dayOrMonthStart(name: string, value: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new AnalyticsFilterInvalidError(`${name} must be a date.`);
  return parsed;
}

const monthStart = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
const monthKey = (d: Date): string => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

/** The months a range covers, first to last. */
export function monthsBetween(from: Date, to: Date): string[] {
  const out: string[] = [];
  for (let m = monthStart(from); m <= to; m = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1))) out.push(monthKey(m));
  return out;
}

export function checkedRange(params: AnalyticsParams, now: Date = new Date()): { from: Date; to: Date } {
  const to = params.to === undefined ? now : dayOrMonthStart('to', params.to);
  const from = params.from === undefined
    ? new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() - (DEFAULT_RANGE_MONTHS - 1), 1))
    : dayOrMonthStart('from', params.from);
  if (from > to) throw new AnalyticsFilterInvalidError('from must not be after to.');
  if (monthsBetween(from, to).length > MAX_RANGE_MONTHS) {
    throw new AnalyticsFilterInvalidError(`the range may cover at most ${MAX_RANGE_MONTHS} months.`);
  }
  return { from, to };
}

export function checkedFilters(params: AnalyticsParams): { businessType: string | null; status: string | null; planKey: string | null } {
  if (params.businessType !== undefined && !Object.prototype.hasOwnProperty.call(BUSINESS_TYPES, params.businessType)) {
    throw new AnalyticsFilterInvalidError(`unknown business type "${params.businessType}".`);
  }
  if (params.status !== undefined && !(TENANT_STATUSES as readonly string[]).includes(params.status)) {
    throw new AnalyticsFilterInvalidError(`unknown status "${params.status}".`);
  }
  if (params.planKey !== undefined && !/^[a-z][a-z0-9_]*$/.test(params.planKey)) {
    throw new AnalyticsFilterInvalidError('plan must be a plan key.');
  }
  return { businessType: params.businessType ?? null, status: params.status ?? null, planKey: params.planKey ?? null };
}

/**
 * The businesses counted: tenants matching the filters, with their NEWEST subscription (a business keeps
 * its cancelled and expired history, so "current" is the latest row, not a join to every row).
 */
const SCOPE = `
  scope AS (
    SELECT t.id, t.status, t.business_type, t.created_at,
           s.status AS sub_status, s.current_period_end, p.key AS plan_key
      FROM platform.tenant t
      LEFT JOIN LATERAL (
        SELECT s2.status, s2.current_period_end, s2.plan_id
          FROM platform.subscription s2
         WHERE s2.tenant_id = t.id
         ORDER BY s2.created_at DESC, s2.id DESC
         LIMIT 1) s ON true
      LEFT JOIN platform.plan p ON p.id = s.plan_id
     WHERE ($1::text IS NULL OR t.business_type = $1)
       AND ($2::text IS NULL OR t.status = $2)
       AND ($3::text IS NULL OR p.key = $3))`;

const counts = (rows: ReadonlyArray<{ key: string; n: string }>): Count[] =>
  rows.map((r) => ({ key: r.key, count: Number(r.n) }));

export async function platformOverview(
  client: pg.ClientBase, params: AnalyticsParams = {}, now: Date = new Date(),
): Promise<PlatformOverview> {
  const { from, to } = checkedRange(params, now);
  const f = checkedFilters(params);
  const base = [f.businessType, f.status, f.planKey];

  const grouped = async (column: string): Promise<Count[]> => counts((await client.query<{ key: string; n: string }>(
    `WITH ${SCOPE} SELECT ${column} AS key, count(*)::text AS n FROM scope WHERE ${column} IS NOT NULL
      GROUP BY ${column} ORDER BY count(*) DESC, ${column}`, base)).rows);

  const [byStatus, byBusinessType, bySubStatus, byPlan] = [
    await grouped('status'), await grouped('business_type'), await grouped('sub_status'), await grouped('plan_key'),
  ];

  const totals = (await client.query<{ total: string; none: string; r7: string; r30: string; lapsed: string }>(
    `WITH ${SCOPE}
     SELECT count(*)::text AS total,
            count(*) FILTER (WHERE sub_status IS NULL)::text AS none,
            count(*) FILTER (WHERE sub_status IN ('trialing','active') AND current_period_end >= $4 AND current_period_end < $4::timestamptz + interval '7 days')::text AS r7,
            count(*) FILTER (WHERE sub_status IN ('trialing','active') AND current_period_end >= $4 AND current_period_end < $4::timestamptz + interval '30 days')::text AS r30,
            count(*) FILTER (WHERE sub_status = 'expired')::text AS lapsed
       FROM scope`, [...base, now])).rows[0]!;

  const registered = (await client.query<{ month: string; n: string }>(
    `WITH ${SCOPE}
     SELECT to_char(date_trunc('month', created_at AT TIME ZONE 'UTC'), 'YYYY-MM') AS month, count(*)::text AS n
       FROM scope WHERE created_at >= $4 AND created_at <= $5 GROUP BY 1`, [...base, monthStart(from), to])).rows;
  const byMonth = new Map(registered.map((r) => [r.month, Number(r.n)]));

  const users = (await client.query<{ key: string; n: string; active: string }>(
    `SELECT r.key, count(u.id)::text AS n, count(u.id) FILTER (WHERE u.status = 'active')::text AS active
       FROM platform.platform_role r LEFT JOIN platform.platform_user u ON u.platform_role_id = r.id
      GROUP BY r.key ORDER BY count(u.id) DESC, r.key`)).rows;

  const money = (await client.query<{
    currency: string; invoiced: string; collected: string; outstanding: string; overdue: string; n: string;
  }>(
    `WITH ${SCOPE},
     paid AS (
       SELECT invoice_id, sum(amount_minor) AS captured FROM platform.gateway_payment
        WHERE status = 'captured' AND invoice_id IS NOT NULL GROUP BY invoice_id)
     SELECT i.currency,
            sum(i.total_minor)::text AS invoiced,
            sum(LEAST(COALESCE(paid.captured, 0), i.total_minor))::text AS collected,
            sum(GREATEST(i.total_minor - COALESCE(paid.captured, 0), 0)) FILTER (WHERE i.status = 'issued')::text AS outstanding,
            sum(GREATEST(i.total_minor - COALESCE(paid.captured, 0), 0)) FILTER (WHERE i.status = 'issued' AND i.due_date < current_date)::text AS overdue,
            count(*)::text AS n
       FROM platform.invoice i
       JOIN scope ON scope.id = i.tenant_id
       LEFT JOIN paid ON paid.invoice_id = i.id
      WHERE i.status IN ('issued', 'paid') AND i.issue_date >= $4::date AND i.issue_date <= $5::date
      GROUP BY i.currency ORDER BY i.currency`, [...base, from, to])).rows;

  return {
    generatedAt: now.toISOString(),
    range: { from: monthKey(from), to: monthKey(to) },
    tenants: {
      total: Number(totals.total),
      byStatus,
      byBusinessType,
      registrationsByMonth: monthsBetween(from, to).map((month) => ({ key: month, count: byMonth.get(month) ?? 0 })),
    },
    platformUsers: {
      total: users.reduce((sum, r) => sum + Number(r.n), 0),
      active: users.reduce((sum, r) => sum + Number(r.active), 0),
      byRole: users.map((r) => ({ key: r.key, count: Number(r.n) })),
    },
    subscriptions: {
      byStatus: bySubStatus,
      byPlan,
      withoutSubscription: Number(totals.none),
      renewalsWithin7Days: Number(totals.r7),
      renewalsWithin30Days: Number(totals.r30),
      lapsed: Number(totals.lapsed),
    },
    billing: money.map((r) => ({
      currency: r.currency, invoices: Number(r.n), invoicedMinor: Number(r.invoiced), collectedMinor: Number(r.collected),
      outstandingMinor: Number(r.outstanding ?? 0), overdueMinor: Number(r.overdue ?? 0),
    })),
  };
}

