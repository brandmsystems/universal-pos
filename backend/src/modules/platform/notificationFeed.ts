import type pg from 'pg';

/**
 * The platform notification feed: what the people who run the platform should look at, read from the
 * records that already exist.
 *
 * ###########################################################################
 * NOTHING IS STORED, AND NOTHING IS A SECOND SYSTEM.
 *
 * `platform.outbox` is the delivery queue for messages the platform SENDS (owner invites, entitlement
 * announcements); it is not a feed for staff and this does not repurpose it. Every item here is a
 * statement about a row that is already the truth: a business that registered (`tenant`), one whose access
 * is restricted (`tenant.status`), a subscription about to end (`subscription`), a payment that failed
 * (`gateway_payment`), an invoice past due (`invoice`), a job that failed (`job_run`), an account that is
 * locked or being guessed at (`platform_user`, `auth_attempt`), an account change (`platform_audit_log`).
 * So there is nothing to fall out of step with, nothing to clean up, and nothing fabricated.
 *
 * Whether an item is UNREAD is a per-person, per-browser convenience, kept by the client; the server
 * keeps no read state, which is why this route only reads.
 *
 * WHAT A ROLE SEES FOLLOWS THE KEYS IT HOLDS: the caller says which sections its role may read, and
 * a section it may not read is simply absent (not shown as empty). The control plane reads no tenant
 * data here: every source is a `platform` table.
 * ###########################################################################
 */

export type Severity = 'info' | 'attention' | 'critical';

export interface Notification {
  /** Stable for the same underlying fact, so a client can remember it was seen. */
  readonly id: string;
  readonly kind: string;
  readonly severity: Severity;
  readonly title: string;
  readonly detail: string;
  readonly occurredAt: string;
  readonly tenantId: string | null;
  readonly tenantName: string | null;
}

export interface FeedAccess {
  /** `platform.tenant.view`: registrations and restricted businesses. */
  readonly tenants: boolean;
  /** `platform.subscription.view`: subscriptions ending or lapsed. */
  readonly subscriptions: boolean;
  /** `platform.payment.view`: failed payments. */
  readonly payments: boolean;
  /** `platform.invoice.view`: invoices past their due date. */
  readonly invoices: boolean;
  /** `platform.settings.view`: failed background jobs. */
  readonly jobs: boolean;
  /** `platform.user.view`: locked accounts and repeated failed sign-ins. */
  readonly security: boolean;
  /** `platform.audit.view`: changes to platform accounts. */
  readonly accounts: boolean;
}

export const FEED_DAYS = 30;
export const FEED_DEFAULT = 50;
export const FEED_MAX = 100;
const PER_SECTION = 25;
const RESTRICTED_STATUSES = ['soft_lock', 'hard_lock', 'retention', 'purge_pending', 'purged', 'deactivated'];
const STATUS_WORDS: Readonly<Record<string, string>> = {
  soft_lock: 'soft locked (read-only)', hard_lock: 'hard locked (sign-in blocked)', retention: 'in retention',
  purge_pending: 'awaiting purge', purged: 'purged', deactivated: 'deactivated',
};
const ACCOUNT_ACTIONS: Readonly<Record<string, string>> = {
  'platform_user.created': 'Platform user created', 'platform_user.role_changed': 'Platform user role changed',
  'platform_user.status_changed': 'Platform user switched on or off', 'platform_user.password_reset': 'Platform user password reset',
  'platform_user.sessions_revoked': 'Platform user sessions ended', 'platform_user.edited': 'Platform user details changed',
};

const money = (minor: string, currency: string): string => `${currency} ${(Number(minor) / 100).toFixed(2)}`;
const ts = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString();

export async function notificationFeed(
  client: pg.ClientBase, access: FeedAccess, limit: number = FEED_DEFAULT, now: Date = new Date(),
): Promise<readonly Notification[]> {
  const cap = Math.min(Math.max(Math.trunc(limit), 1), FEED_MAX);
  const since = new Date(now.getTime() - FEED_DAYS * 86_400_000);
  const items: Notification[] = [];

  if (access.tenants) {
    const created = await client.query<{ id: string; name: string; business_type: string; created_at: Date }>(
      `SELECT id, name, business_type, created_at FROM platform.tenant WHERE created_at >= $1 ORDER BY created_at DESC LIMIT ${PER_SECTION}`, [since]);
    for (const r of created.rows) {
      items.push({ id: `tenant.registered:${r.id}`, kind: 'tenant_registered', severity: 'info', title: 'New business registered',
        detail: `${r.name} (${r.business_type.replace(/_/g, ' ')})`, occurredAt: ts(r.created_at), tenantId: r.id, tenantName: r.name });
    }
    const restricted = await client.query<{ id: string; name: string; status: string; status_changed_at: Date }>(
      `SELECT id, name, status, status_changed_at FROM platform.tenant WHERE status = ANY($1::text[]) AND status_changed_at >= $2
        ORDER BY status_changed_at DESC LIMIT ${PER_SECTION}`, [RESTRICTED_STATUSES, since]);
    for (const r of restricted.rows) {
      items.push({ id: `tenant.status:${r.id}:${r.status}`, kind: 'tenant_restricted', severity: r.status === 'deactivated' ? 'attention' : 'critical',
        title: 'Business restricted', detail: `${r.name} is ${STATUS_WORDS[r.status] ?? r.status}`, occurredAt: ts(r.status_changed_at), tenantId: r.id, tenantName: r.name });
    }
  }

  if (access.subscriptions) {
    const ending = await client.query<{ id: string; tenant_id: string; name: string; status: string; current_period_end: Date }>(
      `SELECT s.id, t.id AS tenant_id, t.name, s.status, s.current_period_end
         FROM platform.subscription s JOIN platform.tenant t ON t.id = s.tenant_id
        WHERE (s.status IN ('trialing', 'active') AND s.current_period_end >= $1 AND s.current_period_end < $1::timestamptz + interval '7 days')
           OR (s.status = 'past_due')
           OR (s.status = 'expired' AND s.current_period_end >= $2)
        ORDER BY s.current_period_end ASC LIMIT ${PER_SECTION}`, [now, since]);
    for (const r of ending.rows) {
      const lapsed = r.status === 'expired';
      items.push({
        id: `subscription:${r.id}:${r.status}`, kind: lapsed ? 'subscription_expired' : r.status === 'past_due' ? 'subscription_past_due' : 'subscription_ending',
        severity: lapsed || r.status === 'past_due' ? 'critical' : 'attention',
        title: lapsed ? 'Subscription expired' : r.status === 'past_due' ? 'Subscription past due' : 'Subscription ending soon',
        detail: `${r.name}: ${lapsed ? 'ended' : 'period ends'} ${ts(r.current_period_end).slice(0, 10)}`, occurredAt: ts(r.current_period_end), tenantId: r.tenant_id, tenantName: r.name,
      });
    }
  }

  if (access.payments) {
    const failed = await client.query<{ id: string; tenant_id: string; name: string; amount_minor: string; currency: string; failure_code: string | null; created_at: Date }>(
      `SELECT g.id, t.id AS tenant_id, t.name, g.amount_minor::text, g.currency, g.failure_code, g.created_at
         FROM platform.gateway_payment g JOIN platform.tenant t ON t.id = g.tenant_id
        WHERE g.status = 'failed' AND g.created_at >= $1 ORDER BY g.created_at DESC LIMIT ${PER_SECTION}`, [since]);
    for (const r of failed.rows) {
      items.push({ id: `payment.failed:${r.id}`, kind: 'payment_failed', severity: 'attention', title: 'Payment failed',
        detail: `${r.name}: ${money(r.amount_minor, r.currency)}${r.failure_code === null ? '' : ` (${r.failure_code})`}`, occurredAt: ts(r.created_at), tenantId: r.tenant_id, tenantName: r.name });
    }
  }

  if (access.invoices) {
    const overdue = await client.query<{ id: string; tenant_id: string; name: string; number: string; total_minor: string; currency: string; due_date: string }>(
      `SELECT i.id, t.id AS tenant_id, t.name, i.number, i.total_minor::text, i.currency, i.due_date::text
         FROM platform.invoice i JOIN platform.tenant t ON t.id = i.tenant_id
        WHERE i.status = 'issued' AND i.due_date < CURRENT_DATE ORDER BY i.due_date DESC LIMIT ${PER_SECTION}`);
    for (const r of overdue.rows) {
      items.push({ id: `invoice.overdue:${r.id}`, kind: 'invoice_overdue', severity: 'attention', title: 'Invoice overdue',
        detail: `${r.name}: ${r.number}, ${money(r.total_minor, r.currency)}, due ${r.due_date}`, occurredAt: `${r.due_date}T00:00:00.000Z`, tenantId: r.tenant_id, tenantName: r.name });
    }
  }

  if (access.jobs) {
    const failed = await client.query<{ id: string; job_name: string; detail: string | null; started_at: Date }>(
      `SELECT id, job_name, left(detail, 200) AS detail, started_at FROM platform.job_run
        WHERE outcome = 'failed' AND started_at >= $1 ORDER BY started_at DESC LIMIT ${PER_SECTION}`, [new Date(now.getTime() - 7 * 86_400_000)]);
    for (const r of failed.rows) {
      items.push({ id: `job.failed:${r.id}`, kind: 'job_failed', severity: 'critical', title: 'Background job failed',
        detail: `${r.job_name}${r.detail === null ? '' : `: ${r.detail}`}`, occurredAt: ts(r.started_at), tenantId: null, tenantName: null });
    }
  }

  if (access.security) {
    const locked = await client.query<{ id: string; email: string; locked_until: Date; updated_at: Date }>(
      `SELECT id, email::text AS email, locked_until, updated_at FROM platform.platform_user WHERE locked_until > $1 ORDER BY locked_until DESC LIMIT ${PER_SECTION}`, [now]);
    for (const r of locked.rows) {
      items.push({ id: `account.locked:${r.id}:${ts(r.locked_until)}`, kind: 'account_locked', severity: 'critical', title: 'Platform account locked',
        detail: `${r.email} is locked after repeated failed sign-ins, until ${ts(r.locked_until).slice(0, 16).replace('T', ' ')} UTC`, occurredAt: ts(r.updated_at), tenantId: null, tenantName: null });
    }
    const guessed = await client.query<{ subject: string; n: string; last: Date }>(
      `SELECT lower(claimed_subject) AS subject, count(*)::text AS n, max(occurred_at) AS last
         FROM platform.auth_attempt
        WHERE method = 'password' AND outcome = 'rejected' AND platform_user_id IS NULL AND tenant_id IS NULL
          AND claimed_subject LIKE '%@%' AND occurred_at >= $1::timestamptz - interval '24 hours'
        GROUP BY lower(claimed_subject) HAVING count(*) >= 5 ORDER BY max(occurred_at) DESC LIMIT ${PER_SECTION}`, [now]);
    for (const r of guessed.rows) {
      items.push({ id: `signin.failed:${r.subject}:${ts(r.last).slice(0, 13)}`, kind: 'signin_failures', severity: 'attention', title: 'Repeated failed sign-ins',
        detail: `${r.n} refused sign-ins for ${r.subject} in the last 24 hours`, occurredAt: ts(r.last), tenantId: null, tenantName: null });
    }
  }

  if (access.accounts) {
    const changes = await client.query<{ id: string; action: string; actor_email: string; target_id: string | null; occurred_at: Date; target_email: string | null }>(
      `SELECT l.id, l.action, l.actor_email::text AS actor_email, l.target_id, l.occurred_at, u.email::text AS target_email
         FROM platform.platform_audit_log l
         LEFT JOIN platform.platform_user u ON l.target_id ~* '^[0-9a-f-]{36}$' AND u.id::text = l.target_id
        WHERE l.action = ANY($1::text[]) AND l.occurred_at >= $2 ORDER BY l.occurred_at DESC LIMIT ${PER_SECTION}`, [Object.keys(ACCOUNT_ACTIONS), since]);
    for (const r of changes.rows) {
      items.push({ id: `account.change:${r.id}`, kind: 'account_change', severity: r.action === 'platform_user.role_changed' || r.action === 'platform_user.password_reset' ? 'attention' : 'info',
        title: ACCOUNT_ACTIONS[r.action] ?? r.action, detail: `${r.target_email ?? 'an account'} · by ${r.actor_email}`, occurredAt: ts(r.occurred_at), tenantId: null, tenantName: null });
    }
  }

  return items.sort((a, b) => (a.occurredAt < b.occurredAt ? 1 : a.occurredAt > b.occurredAt ? -1 : a.id.localeCompare(b.id))).slice(0, cap);
}
