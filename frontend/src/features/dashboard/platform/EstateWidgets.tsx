import type { ReactElement } from 'react';
import { businessTypeOf } from '@universalpos/shared';
import type { Remote } from '../../../lib/remote.js';
import { LinesSkeleton } from '@/components/ui/skeleton.js';
import { BarList, EmptyNote, UnavailableNote, WidgetCard } from '../../../components/common/widgets.js';

/**
 * The Super Admin's estate widgets. Each one is composed from a route the console
 * already reads (`/tenants`, `/audit/recent`); none is estimated.
 */

export interface ClientRow {
  readonly tenantId: string;
  readonly status: string;
  readonly businessType?: string;
  readonly subscriptionStatus?: string | null;
}

export interface ActivityRow {
  readonly occurredAt: string;
  readonly actorEmail: string;
  readonly actorRole: string;
  readonly action: string;
  readonly tenantName: string | null;
}

/** Counts by a key, largest first; the caller supplies how to name a key. */
export function tally<T>(rows: readonly T[], keyOf: (row: T) => string): { key: string; value: number }[] {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(keyOf(row), (counts.get(keyOf(row)) ?? 0) + 1);
  return [...counts.entries()].map(([key, value]) => ({ key, value })).sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
}

/** Skeleton while asked and unanswered, a note when the read failed, else the widget's own content. */
function Gate<T>(props: {
  remote: Remote<T>; label: string; lines?: number; children: (value: T) => ReactElement;
}): ReactElement {
  if (props.remote.state === 'unknown') {
    return props.remote.reason === 'never-read'
      ? <LinesSkeleton label={props.label} lines={props.lines ?? 3} />
      : <UnavailableNote reason={props.remote.reason} />;
  }
  return props.children(props.remote.value);
}

export function ClientsByType(props: { clients: Remote<readonly ClientRow[]> }): ReactElement {
  return (
    <WidgetCard title="Clients by business type" hint="How many businesses of each kind are on the platform.">
      <Gate remote={props.clients} label="clients by business type">
        {(rows) => rows.length === 0
          ? <EmptyNote>No client has been created yet.</EmptyNote>
          : <BarList rows={tally(rows, (c) => businessTypeOf(c.businessType).label)
              .map((t) => ({ label: t.key, value: t.value }))} />}
      </Gate>
    </WidgetCard>
  );
}

const SUBSCRIPTION_WORDS: Readonly<Record<string, string>> = {
  trialing: 'Trial', active: 'Active', past_due: 'Past due', cancelled: 'Cancelled', expired: 'Expired',
  none: 'No subscription',
};

export function SubscriptionsByStatus(props: { clients: Remote<readonly ClientRow[]> }): ReactElement {
  return (
    <WidgetCard title="Subscriptions" hint="Where each client's subscription stands today.">
      <Gate remote={props.clients} label="subscriptions">
        {(rows) => rows.length === 0
          ? <EmptyNote>No client has been created yet.</EmptyNote>
          : <BarList rows={tally(rows, (c) => c.subscriptionStatus ?? 'none')
              .map((t) => ({ label: SUBSCRIPTION_WORDS[t.key] ?? t.key, value: t.value }))} />}
      </Gate>
    </WidgetCard>
  );
}

/** `tenant.provisioned` -> Tenant provisioned. */
export function actionWords(action: string): string {
  const text = action.replace(/[._]/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const when = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toISOString().slice(0, 16).replace('T', ' ');
};

export function RecentActivity(props: { activity: Remote<readonly ActivityRow[]> }): ReactElement {
  return (
    <WidgetCard title="Recent activity" hint="The latest decisions made on the control plane.">
      <Gate remote={props.activity} label="recent activity" lines={5}>
        {(rows) => rows.length === 0
          ? <EmptyNote>Nothing has been recorded yet.</EmptyNote>
          : (
            <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
              {rows.map((row) => (
                <li key={`${row.occurredAt}-${row.action}-${row.actorEmail}`}
                  className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2.5 text-sm">
                  <span className="min-w-0 grow">
                    <span className="font-medium">{actionWords(row.action)}</span>
                    {row.tenantName !== null && <span className="text-muted-foreground"> · {row.tenantName}</span>}
                  </span>
                  <span className="shrink-0 truncate text-xs text-muted-foreground">{row.actorEmail}</span>
                  <time dateTime={row.occurredAt} className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                    {when(row.occurredAt)}
                  </time>
                </li>
              ))}
            </ul>
          )}
      </Gate>
    </WidgetCard>
  );
}
