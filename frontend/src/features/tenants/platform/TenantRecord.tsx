import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { PlatformApiError, type PlatformApi } from '../../../services/platformApi.js';
import { known, unknown, type Remote } from '../../../lib/remote.js';
import { money } from '../../billing/platform/Plans.js';
import { LinesSkeleton } from '@/components/ui/skeleton.js';

/**
 * A business's platform record, for its detail dialog: the modules it has, the latest usage figures the
 * tenant plane has pushed up, every subscription it has had, and its most recent audit events.
 *
 * Control-plane facts only. Usage is a daily aggregate, not orders; a figure that has not arrived is
 * "not reported yet", never zero; an audit read this role may not make says so instead of looking empty.
 */

export interface SubscriptionLine {
  readonly subscriptionId: string; readonly status: string; readonly planName: string; readonly planKey: string;
  readonly planRetired: boolean; readonly planVersion: number; readonly priceMinor: number; readonly currency: string;
  readonly billingPeriod: string; readonly periodStart: string; readonly periodEnd: string; readonly cancelledAt: string | null;
  readonly daysToPeriodEnd: number;
}
export interface Record_ {
  readonly modules: readonly { key: string; enabled: boolean; changedAt: string }[];
  readonly usage: readonly { metric: string; kind: string; value: number; asOf: string }[];
  readonly subscriptions: readonly SubscriptionLine[];
}
interface AuditLine { readonly id: string; readonly occurredAt: string; readonly actorEmail: string; readonly action: string }

const moduleLabel = (key: string): string => key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const day = (iso: string): string => iso.slice(0, 10);

const METRIC_WORDS: Readonly<Record<string, string>> = {
  branches: 'Branches', users: 'Users', storage_bytes: 'Storage (bytes)', 'orders.created': 'Orders opened',
};
const STATUS_WORDS: Readonly<Record<string, string>> = {
  trialing: 'Trial', active: 'Active', past_due: 'Past due', cancelled: 'Cancelled', expired: 'Expired',
};

const isRecord = (value: unknown): value is Record_ =>
  typeof value === 'object' && value !== null && Array.isArray((value as Record_).modules)
  && Array.isArray((value as Record_).usage) && Array.isArray((value as Record_).subscriptions);

export function TenantRecord(props: { api: PlatformApi; tenantId: string }): ReactElement {
  const [record, setRecord] = useState<Remote<Record_>>(unknown<Record_>());
  const [audit, setAudit] = useState<Remote<readonly AuditLine[]>>(unknown<readonly AuditLine[]>());

  useEffect(() => {
    let live = true;
    props.api.get<Record_>(`/tenants/${props.tenantId}/detail`)
      .then((value) => { if (live) setRecord(isRecord(value) ? known(value) : unknown<Record_>('read-failed')); })
      .catch((error: unknown) => { if (live) setRecord(unknown<Record_>(error instanceof PlatformApiError && error.failure.kind === 'refused' && error.failure.status === 403 ? 'not-permitted' : 'read-failed')); });
    props.api.get<{ rows: readonly AuditLine[] }>(`/audit?tenant=${props.tenantId}&limit=8`)
      .then((value) => { if (live) setAudit(Array.isArray(value?.rows) ? known(value.rows) : unknown<readonly AuditLine[]>('read-failed')); })
      .catch((error: unknown) => { if (live) setAudit(unknown<readonly AuditLine[]>(error instanceof PlatformApiError && error.failure.kind === 'refused' && error.failure.status === 403 ? 'not-permitted' : 'read-failed')); });
    return () => { live = false; };
  }, [props.api, props.tenantId]);

  return (
    <div className="flex flex-col gap-5" data-testid="tenant-record">
      <section className="flex flex-col gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-subtle-foreground">Modules</span>
        {record.state === 'unknown'
          ? (record.reason === 'never-read' ? <LinesSkeleton label="modules" lines={2} />
            : <span className="text-sm text-muted-foreground">{record.reason === 'not-permitted' ? 'This role cannot read the platform record.' : 'The platform record could not be read, so this is unknown — not empty.'}</span>)
          : (
            <div className="flex flex-wrap gap-1.5">
              {record.value.modules.filter((m) => m.enabled).map((m) => (
                <span key={m.key} className="rounded-full border border-border px-2 py-0.5 text-xs">{moduleLabel(m.key)}</span>
              ))}
              {record.value.modules.filter((m) => m.enabled).length === 0 && <span className="text-sm text-muted-foreground">No module is switched on.</span>}
            </div>
          )}
      </section>

      {record.state !== 'unknown' && (
        <>
          <section className="flex flex-col gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-subtle-foreground">Usage (daily aggregates)</span>
            {record.value.usage.length === 0
              ? <span className="text-sm text-muted-foreground">Not reported yet. The business has not sent a daily usage figure, which is different from zero.</span>
              : (
                <ul className="m-0 grid list-none gap-x-6 gap-y-1 p-0 sm:grid-cols-2">
                  {record.value.usage.map((u) => (
                    <li key={u.metric} className="flex justify-between gap-3 text-sm">
                      <span>{METRIC_WORDS[u.metric] ?? u.metric}{u.kind === 'flow' ? ' (that day)' : ''}</span>
                      <span className="font-mono tabular-nums">{u.value} <span className="text-xs text-muted-foreground">as of {u.asOf}</span></span>
                    </li>
                  ))}
                </ul>
              )}
          </section>

          <section className="flex flex-col gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-subtle-foreground">Subscription history</span>
            {record.value.subscriptions.length === 0
              ? <span className="text-sm text-muted-foreground">No subscription on record.</span>
              : (
                <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
                  {record.value.subscriptions.map((s) => (
                    <li key={s.subscriptionId} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-sm">
                      <span className="font-semibold">{STATUS_WORDS[s.status] ?? s.status}</span>
                      <span>{s.planName} v{s.planVersion}{s.planRetired ? ' (plan retired)' : ''}</span>
                      <span className="font-mono text-xs">{money(s.priceMinor, s.currency)} / {s.billingPeriod === 'yearly' ? 'year' : 'month'}</span>
                      <span className="font-mono text-xs text-muted-foreground">{day(s.periodStart)} to {day(s.periodEnd)}</span>
                    </li>
                  ))}
                </ul>
              )}
          </section>
        </>
      )}

      <section className="flex flex-col gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-subtle-foreground">Recent audit events</span>
        {audit.state === 'unknown'
          ? (audit.reason === 'never-read' ? <LinesSkeleton label="audit events" lines={2} />
            : <span className="text-sm text-muted-foreground">{audit.reason === 'not-permitted' ? 'This role cannot read the audit log.' : 'The audit events could not be read, so this is unknown — not empty.'}</span>)
          : audit.value.length === 0
            ? <span className="text-sm text-muted-foreground">No decision has been recorded about this business.</span>
            : (
              <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
                {audit.value.map((a) => (
                  <li key={a.id} className="flex flex-wrap gap-x-3 py-1.5 text-xs">
                    <time dateTime={a.occurredAt} className="font-mono tabular-nums">{a.occurredAt.slice(0, 16).replace('T', ' ')}</time>
                    <span className="font-medium">{a.action}</span>
                    <span className="text-muted-foreground">{a.actorEmail}</span>
                  </li>
                ))}
              </ul>
            )}
      </section>
    </div>
  );
}
