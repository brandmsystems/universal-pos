import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { BUSINESS_TYPE_KEYS, businessTypeOf } from '@universalpos/shared';
import { PlatformApiError, type PlatformApi } from '../../../services/platformApi.js';
import { known, stale, unknown, type Remote } from '../../../lib/remote.js';
import { tenantStatusWord } from '../../../app/platform/tokens.js';
import { money } from '../../billing/platform/Plans.js';
import { StatTile, selectClass } from '../../../components/platform/kit.js';
import { BarList, EmptyNote, WidgetCard } from '../../../components/common/widgets.js';
import { LinesSkeleton } from '@/components/ui/skeleton.js';
import { StatTileSkeleton } from '../../../components/platform/skeletons.js';
import { Button } from '@/components/ui/button.js';
import { Input } from '@/components/ui/input.js';
import { Label } from '@/components/ui/label.js';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table.js';

/**
 * Platform analytics, read from `GET /api/platform/analytics/overview`.
 *
 * Counts and invoice sums come from the control plane's own tables; nothing is computed here but
 * layout, and nothing is estimated. "No invoices" is drawn as that, never as zero rupees, and a
 * failed read is drawn as unknown, never as an empty estate. Monthly recurring revenue is not shown:
 * a plan's list price is not billing data and an invoice period has no fixed length, so the page
 * shows what was invoiced and collected instead.
 */

interface Count { readonly key: string; readonly count: number }
interface MoneyRow {
  readonly currency: string; readonly invoices: number; readonly invoicedMinor: number; readonly collectedMinor: number;
  readonly outstandingMinor: number; readonly overdueMinor: number;
}
export interface Overview {
  readonly generatedAt: string;
  readonly range: { readonly from: string; readonly to: string };
  readonly tenants: {
    readonly total: number; readonly byStatus: readonly Count[]; readonly byBusinessType: readonly Count[];
    readonly registrationsByMonth: readonly Count[];
  };
  readonly platformUsers: { readonly total: number; readonly active: number; readonly byRole: readonly Count[] };
  readonly subscriptions: {
    readonly byStatus: readonly Count[]; readonly byPlan: readonly Count[]; readonly withoutSubscription: number;
    readonly renewalsWithin7Days: number; readonly renewalsWithin30Days: number; readonly lapsed: number;
  };
  readonly billing: readonly MoneyRow[];
}

interface Filters { from: string; to: string; businessType: string; status: string; plan: string }
const NO_FILTERS: Filters = { from: '', to: '', businessType: '', status: '', plan: '' };
const STATUSES = ['active', 'past_due', 'soft_lock', 'hard_lock', 'retention', 'purge_pending', 'purged', 'deactivated'] as const;
/** Access is withheld or the business is on its way out. */
const RESTRICTED = new Set(['soft_lock', 'hard_lock', 'retention', 'purge_pending', 'purged', 'deactivated']);

const SUBSCRIPTION_WORDS: Readonly<Record<string, string>> = {
  trialing: 'Trial', active: 'Active', past_due: 'Past due', cancelled: 'Cancelled', expired: 'Expired',
};
const ROLE_WORDS: Readonly<Record<string, string>> = {
  super_admin: 'Super Admin', sales: 'Sales Person', support: 'Support', billing: 'Billing', read_only: 'Read only',
};

export function queryFor(filters: Filters): string {
  const q = new URLSearchParams();
  if (filters.from !== '') q.set('from', filters.from);
  if (filters.to !== '') q.set('to', filters.to);
  if (filters.businessType !== '') q.set('businessType', filters.businessType);
  if (filters.status !== '') q.set('status', filters.status);
  if (filters.plan !== '') q.set('plan', filters.plan);
  const text = q.toString();
  return `/analytics/overview${text === '' ? '' : `?${text}`}`;
}

/** A cell that a spreadsheet would run as a formula is made text first; quotes and commas are escaped. */
export function csvCell(value: string | number): string {
  const text = String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function csvOf(overview: Overview): string {
  const rows: Array<Array<string | number>> = [
    ['Section', 'Item', 'Value'],
    ['Businesses', 'Total', overview.tenants.total],
    ...overview.tenants.byStatus.map((r): Array<string | number> => ['Businesses by status', tenantStatusWord(r.key), r.count]),
    ...overview.tenants.byBusinessType.map((r): Array<string | number> => ['Businesses by type', businessTypeOf(r.key).label, r.count]),
    ...overview.tenants.registrationsByMonth.map((r): Array<string | number> => ['Registrations', r.key, r.count]),
    ...overview.subscriptions.byStatus.map((r): Array<string | number> => ['Subscriptions by status', SUBSCRIPTION_WORDS[r.key] ?? r.key, r.count]),
    ...overview.subscriptions.byPlan.map((r): Array<string | number> => ['Subscriptions by plan', r.key, r.count]),
    ['Subscriptions', 'Renewing within 7 days', overview.subscriptions.renewalsWithin7Days],
    ['Subscriptions', 'Renewing within 30 days', overview.subscriptions.renewalsWithin30Days],
    ['Subscriptions', 'Lapsed', overview.subscriptions.lapsed],
    ...overview.platformUsers.byRole.map((r): Array<string | number> => ['Platform users', ROLE_WORDS[r.key] ?? r.key, r.count]),
    ...overview.billing.flatMap((b): Array<Array<string | number>> => [
      [`Billing ${b.currency}`, 'Invoiced (minor units)', b.invoicedMinor],
      [`Billing ${b.currency}`, 'Collected (minor units)', b.collectedMinor],
      [`Billing ${b.currency}`, 'Outstanding (minor units)', b.outstandingMinor],
      [`Billing ${b.currency}`, 'Overdue (minor units)', b.overdueMinor],
    ]),
  ];
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = name;
  document.body.appendChild(link); link.click(); link.remove();
  URL.revokeObjectURL(url);
}

function Gate(props: { remote: Remote<Overview>; retry: () => void; children: (value: Overview) => ReactElement }): ReactElement {
  if (props.remote.state === 'unknown') {
    if (props.remote.reason === 'never-read') {
      return (
        <div className="flex flex-col gap-4" aria-busy="true">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{['Businesses', 'Active', 'Past due', 'Restricted'].map((label) => <StatTileSkeleton key={label} label={label} />)}</div>
          <LinesSkeleton label="analytics" lines={5} />
        </div>
      );
    }
    return (
      <div className="rounded-lg border border-dashed border-border p-3.5 text-sm leading-relaxed text-muted-foreground">
        {props.remote.reason === 'not-permitted'
          ? 'This role cannot read platform analytics.'
          : 'Analytics could not be read just now, so nothing below is "zero" — it is unknown.'}
        <div className="mt-2"><Button type="button" size="sm" variant="outline" onClick={props.retry}>Try again</Button></div>
      </div>
    );
  }
  return props.children(props.remote.value);
}

export function Analytics(props: { api: PlatformApi }): ReactElement {
  const [overview, setOverview] = useState<Remote<Overview>>(unknown<Overview>());
  const [plans, setPlans] = useState<readonly { key: string; name: string }[]>([]);
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);
  const [applied, setApplied] = useState<Filters>(NO_FILTERS);
  const [refusal, setRefusal] = useState<string | null>(null);
  const latest = useRef(0);

  const load = useCallback(async (filters: Filters): Promise<void> => {
    const mine = ++latest.current;
    setRefusal(null);
    try {
      const value = await props.api.get<Overview>(queryFor(filters));
      if (mine === latest.current) setOverview(known(value));
    } catch (error) {
      if (mine !== latest.current) return;
      if (error instanceof PlatformApiError && error.failure.kind === 'refused' && error.failure.status === 400) {
        setRefusal(error.message);
        return;
      }
      setOverview((current) => (error instanceof PlatformApiError && error.failure.kind === 'offline'
        ? stale(current)
        : unknown<Overview>(error instanceof PlatformApiError && error.failure.kind === 'refused'
          && error.failure.status === 403 ? 'not-permitted' : 'read-failed')));
    }
  }, [props.api]);

  useEffect(() => { void load(applied); }, [load, applied]);
  useEffect(() => {
    // The plan filter's choices; a failed read leaves it empty and the filter simply has no options.
    props.api.get<readonly { key: string; name: string }[]>('/plans')
      .then((rows) => setPlans(rows.map((p) => ({ key: p.key, name: p.name }))))
      .catch(() => undefined);
  }, [props.api]);

  function apply(event: FormEvent): void {
    event.preventDefault();
    setOverview(unknown<Overview>());
    setApplied(draft);
  }
  function clear(): void {
    setDraft(NO_FILTERS); setOverview(unknown<Overview>()); setApplied(NO_FILTERS);
  }
  const filtersActive = JSON.stringify(applied) !== JSON.stringify(NO_FILTERS);
  const set = (patch: Partial<Filters>): void => setDraft({ ...draft, ...patch });

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h1 className="m-0 text-xl font-bold tracking-tight sm:text-2xl">Analytics</h1>
          <span className="max-w-[680px] text-sm leading-relaxed text-muted-foreground">
            Counts and invoice totals from the control plane's own records. Filters choose which businesses are
            counted; the dates choose the registration months and the invoices (by issue date). No business order,
            bill or customer data is read here.
          </span>
        </div>
        {overview.state !== 'unknown' && (
          <Button type="button" variant="outline" size="sm"
            onClick={() => download(`platform-analytics-${new Date().toISOString().slice(0, 10)}.csv`, csvOf(overview.value))}>
            Export CSV
          </Button>
        )}
      </div>

      <form onSubmit={apply} className="grid gap-3 rounded-lg border border-border bg-card p-3 sm:grid-cols-2 lg:grid-cols-6">
        <div className="flex flex-col gap-1">
          <Label htmlFor="an-type" className="text-xs">Business type</Label>
          <select id="an-type" className={selectClass} value={draft.businessType} onChange={(e) => set({ businessType: e.target.value })}>
            <option value="">All types</option>
            {BUSINESS_TYPE_KEYS.map((key) => <option key={key} value={key}>{businessTypeOf(key).label}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="an-status" className="text-xs">Status</Label>
          <select id="an-status" className={selectClass} value={draft.status} onChange={(e) => set({ status: e.target.value })}>
            <option value="">Any status</option>
            {STATUSES.map((key) => <option key={key} value={key}>{tenantStatusWord(key)}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="an-plan" className="text-xs">Plan</Label>
          <select id="an-plan" className={selectClass} value={draft.plan} onChange={(e) => set({ plan: e.target.value })}>
            <option value="">Any plan</option>
            {plans.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="an-from" className="text-xs">From</Label>
          <Input id="an-from" type="date" value={draft.from} onChange={(e) => set({ from: e.target.value })} />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="an-to" className="text-xs">To</Label>
          <Input id="an-to" type="date" value={draft.to} onChange={(e) => set({ to: e.target.value })} />
        </div>
        <div className="flex items-end gap-2">
          <Button type="submit" size="sm">Apply</Button>
          {(filtersActive || JSON.stringify(draft) !== JSON.stringify(NO_FILTERS)) && (
            <Button type="button" size="sm" variant="outline" onClick={clear}>Clear</Button>
          )}
        </div>
      </form>

      {refusal !== null && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-card p-3 text-sm text-destructive">{refusal}</div>
      )}

      {refusal === null && <Gate remote={overview} retry={() => { void load(applied); }}>
        {(o) => {
          const count = (rows: readonly Count[], key: string): number => rows.find((r) => r.key === key)?.count ?? 0;
          const restricted = o.tenants.byStatus.filter((r) => RESTRICTED.has(r.key)).reduce((sum, r) => sum + r.count, 0);
          return (
            <>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <StatTile label="Businesses" value={o.tenants.total}
                  caption={filtersActive ? 'matching the filters' : 'all businesses on the platform'} />
                <StatTile label="Active" value={count(o.tenants.byStatus, 'active')} caption="serving normally" />
                <StatTile label="Past due" value={count(o.tenants.byStatus, 'past_due')} tone={count(o.tenants.byStatus, 'past_due') > 0 ? 'warn' : undefined}
                  caption="payment overdue, still serving" />
                <StatTile label="Restricted" value={restricted} tone={restricted > 0 ? 'warn' : undefined}
                  caption="soft or hard locked, retained, purged or deactivated" />
                <StatTile label="Platform users" value={o.platformUsers.total} caption={`${o.platformUsers.active} active`} />
                <StatTile label="Renewing in 30 days" value={o.subscriptions.renewalsWithin30Days} caption={`${o.subscriptions.renewalsWithin7Days} within 7 days`} />
                <StatTile label="Lapsed" value={o.subscriptions.lapsed} caption="newest subscription expired" />
                <StatTile label="No subscription" value={o.subscriptions.withoutSubscription} caption="businesses with none on record" />
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <WidgetCard title="Businesses by type" hint="From the business-type registry.">
                  {o.tenants.byBusinessType.length === 0
                    ? <EmptyNote>No business matches these filters.</EmptyNote>
                    : <BarList rows={o.tenants.byBusinessType.map((r) => ({ label: businessTypeOf(r.key).label, value: r.count }))} />}
                </WidgetCard>
                <WidgetCard title="Businesses by status" hint="Where each business stands on the suspension ladder.">
                  {o.tenants.byStatus.length === 0
                    ? <EmptyNote>No business matches these filters.</EmptyNote>
                    : <BarList rows={o.tenants.byStatus.map((r) => ({ label: tenantStatusWord(r.key), value: r.count }))} />}
                </WidgetCard>
                <WidgetCard title="Registrations by month" hint={`New businesses, ${o.range.from} to ${o.range.to}. A month with none is shown as 0.`}>
                  <BarList rows={o.tenants.registrationsByMonth.map((r) => ({ label: r.key, value: r.count }))} />
                </WidgetCard>
                <WidgetCard title="Subscriptions" hint="Each business's newest subscription.">
                  {o.subscriptions.byStatus.length === 0
                    ? <EmptyNote>No subscription matches these filters.</EmptyNote>
                    : <BarList rows={o.subscriptions.byStatus.map((r) => ({ label: SUBSCRIPTION_WORDS[r.key] ?? r.key, value: r.count }))} />}
                </WidgetCard>
                <WidgetCard title="Plan distribution" hint="Retired plans stay listed for the businesses still on them.">
                  {o.subscriptions.byPlan.length === 0
                    ? <EmptyNote>No subscription matches these filters.</EmptyNote>
                    : <BarList rows={o.subscriptions.byPlan.map((r) => ({ label: r.key, value: r.count }))} />}
                </WidgetCard>
                <WidgetCard title="Platform users by role">
                  <BarList rows={o.platformUsers.byRole.map((r) => ({ label: ROLE_WORDS[r.key] ?? r.key, value: r.count }))} />
                </WidgetCard>
              </div>

              <WidgetCard title="Billing" hint="Issued and paid invoices by issue date, per currency. Collected is captured gateway payments; this is not monthly recurring revenue.">
                {o.billing.length === 0 ? (
                  <EmptyNote>No invoice has been issued in this window.</EmptyNote>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="hover:bg-transparent">
                          <TableHead>Currency</TableHead><TableHead className="text-right">Invoices</TableHead>
                          <TableHead className="text-right">Invoiced</TableHead><TableHead className="text-right">Collected</TableHead>
                          <TableHead className="text-right">Outstanding</TableHead><TableHead className="text-right">Overdue</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {o.billing.map((b) => (
                          <TableRow key={b.currency}>
                            <TableCell className="font-mono text-xs">{b.currency}</TableCell>
                            <TableCell className="text-right font-mono text-xs">{b.invoices}</TableCell>
                            <TableCell className="text-right font-mono text-xs">{money(b.invoicedMinor, b.currency)}</TableCell>
                            <TableCell className="text-right font-mono text-xs">{money(b.collectedMinor, b.currency)}</TableCell>
                            <TableCell className="text-right font-mono text-xs">{money(b.outstandingMinor, b.currency)}</TableCell>
                            <TableCell className={`text-right font-mono text-xs ${b.overdueMinor > 0 ? 'text-status-warn' : ''}`}>{money(b.overdueMinor, b.currency)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </WidgetCard>
            </>
          );
        }}
      </Gate>}
    </div>
  );
}
