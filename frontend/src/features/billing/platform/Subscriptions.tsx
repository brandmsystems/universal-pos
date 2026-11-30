import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { BUSINESS_TYPE_KEYS, businessTypeOf } from '@universalpos/shared';
import { PlatformApiError, type PlatformApi } from '../../../services/platformApi.js';
import { known, stale, unknown, type Remote } from '../../../lib/remote.js';
import { money } from './Plans.js';
import { selectClass } from '../../../components/platform/kit.js';
import { ListSkeleton } from '../../../components/platform/skeletons.js';
import { Button } from '@/components/ui/button.js';
import { Label } from '@/components/ui/label.js';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table.js';

/**
 * Every subscription on the platform, soonest renewal first.
 *
 * Each row shows the plan version the business was SOLD on and that version's price, never the plan's
 * current price. A retired plan stays visible (its subscribers keep it) and is marked, and the screen
 * offers no way to put anyone on one: changing a plan is done from the business, and the server refuses
 * a retired plan. Standard and Pro are retired; only Basic is sold. Nothing here is estimated.
 */

export interface Row {
  readonly subscriptionId: string; readonly tenantId: string; readonly tenantName: string; readonly tenantSlug: string;
  readonly businessType: string; readonly tenantStatus: string; readonly status: string; readonly planKey: string;
  readonly planName: string; readonly planRetired: boolean; readonly planVersion: number; readonly priceMinor: number;
  readonly currency: string; readonly billingPeriod: string; readonly periodStart: string; readonly periodEnd: string;
  readonly cancelAt: string | null; readonly daysToPeriodEnd: number;
}

interface Filters { status: string; plan: string; businessType: string; endingWithinDays: string }
const NO_FILTERS: Filters = { status: '', plan: '', businessType: '', endingWithinDays: '' };
const STATUS_WORDS: Readonly<Record<string, string>> = {
  trialing: 'Trial', active: 'Active', past_due: 'Past due', cancelled: 'Cancelled', expired: 'Expired',
};
const ENDING: readonly { value: string; label: string }[] = [
  { value: '', label: 'Any renewal date' }, { value: '7', label: 'Ending within 7 days' },
  { value: '30', label: 'Ending within 30 days' }, { value: '90', label: 'Ending within 90 days' },
];

export function queryFor(filters: Filters): string {
  const q = new URLSearchParams({ limit: '200' });
  if (filters.status !== '') q.set('status', filters.status);
  if (filters.plan !== '') q.set('plan', filters.plan);
  if (filters.businessType !== '') q.set('businessType', filters.businessType);
  if (filters.endingWithinDays !== '') q.set('endingWithinDays', filters.endingWithinDays);
  return `/subscriptions?${q.toString()}`;
}

/** The renewal column: a date and how far away it is, in words, never a computed guess. */
export function renewalWords(row: Pick<Row, 'status' | 'periodEnd' | 'daysToPeriodEnd'>): string {
  const date = row.periodEnd.slice(0, 10);
  if (row.status === 'cancelled' || row.status === 'expired') return `ended ${date}`;
  if (row.daysToPeriodEnd < 0) return `${date} (${Math.abs(row.daysToPeriodEnd)} days ago)`;
  if (row.daysToPeriodEnd === 0) return `${date} (today)`;
  return `${date} (in ${row.daysToPeriodEnd} day${row.daysToPeriodEnd === 1 ? '' : 's'})`;
}

export function Subscriptions(props: { api: PlatformApi }): ReactElement {
  const [rows, setRows] = useState<Remote<readonly Row[]>>(unknown<readonly Row[]>());
  const [plans, setPlans] = useState<readonly { key: string; name: string }[]>([]);
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);
  const [applied, setApplied] = useState<Filters>(NO_FILTERS);
  const [refusal, setRefusal] = useState<string | null>(null);
  const latest = useRef(0);

  const load = useCallback(async (filters: Filters): Promise<void> => {
    const mine = ++latest.current;
    setRefusal(null);
    try {
      const value = await props.api.get<readonly Row[]>(queryFor(filters));
      if (mine === latest.current) setRows(Array.isArray(value) ? known(value) : unknown<readonly Row[]>('read-failed'));
    } catch (error) {
      if (mine !== latest.current) return;
      if (error instanceof PlatformApiError && error.failure.kind === 'refused' && error.failure.status === 400) { setRefusal(error.message); return; }
      setRows((current) => (error instanceof PlatformApiError && error.failure.kind === 'offline' ? stale(current)
        : unknown<readonly Row[]>(error instanceof PlatformApiError && error.failure.kind === 'refused' && error.failure.status === 403 ? 'not-permitted' : 'read-failed')));
    }
  }, [props.api]);
  useEffect(() => { void load(applied); }, [load, applied]);
  useEffect(() => {
    props.api.get<readonly { key: string; name: string }[]>('/plans')
      .then((value) => { if (Array.isArray(value)) setPlans(value.map((p) => ({ key: p.key, name: p.name }))); })
      .catch(() => undefined);
  }, [props.api]);

  function apply(event: FormEvent): void { event.preventDefault(); setRows(unknown<readonly Row[]>()); setApplied(draft); }
  function clear(): void { setDraft(NO_FILTERS); setRows(unknown<readonly Row[]>()); setApplied(NO_FILTERS); }
  const set = (patch: Partial<Filters>): void => setDraft({ ...draft, ...patch });
  const filtersActive = JSON.stringify(applied) !== JSON.stringify(NO_FILTERS);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-xl font-bold tracking-tight sm:text-2xl">Subscriptions</h1>
        <span className="max-w-[720px] text-sm leading-relaxed text-muted-foreground">
          Every subscription, soonest renewal first. The price is the plan version each business was sold on, so a later
          price change never rewrites it. Only the Basic plan is sold; retired plans stay listed for the businesses still on them.
        </span>
      </div>

      <form onSubmit={apply} className="grid gap-3 rounded-lg border border-border bg-card p-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="flex flex-col gap-1"><Label htmlFor="sub-status" className="text-xs">Status</Label>
          <select id="sub-status" className={selectClass} value={draft.status} onChange={(e) => set({ status: e.target.value })}>
            <option value="">Any status</option>
            {Object.entries(STATUS_WORDS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></div>
        <div className="flex flex-col gap-1"><Label htmlFor="sub-plan" className="text-xs">Plan</Label>
          <select id="sub-plan" className={selectClass} value={draft.plan} onChange={(e) => set({ plan: e.target.value })}>
            <option value="">Any plan</option>
            {plans.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
          </select></div>
        <div className="flex flex-col gap-1"><Label htmlFor="sub-type" className="text-xs">Business type</Label>
          <select id="sub-type" className={selectClass} value={draft.businessType} onChange={(e) => set({ businessType: e.target.value })}>
            <option value="">All types</option>
            {BUSINESS_TYPE_KEYS.map((key) => <option key={key} value={key}>{businessTypeOf(key).label}</option>)}
          </select></div>
        <div className="flex flex-col gap-1"><Label htmlFor="sub-end" className="text-xs">Renewal</Label>
          <select id="sub-end" className={selectClass} value={draft.endingWithinDays} onChange={(e) => set({ endingWithinDays: e.target.value })}>
            {ENDING.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select></div>
        <div className="flex items-end gap-2">
          <Button type="submit" size="sm">Apply</Button>
          {(filtersActive || JSON.stringify(draft) !== JSON.stringify(NO_FILTERS)) && <Button type="button" size="sm" variant="outline" onClick={clear}>Clear</Button>}
        </div>
      </form>

      {refusal !== null && <div role="alert" className="rounded-lg border border-destructive/40 bg-card p-3 text-sm text-destructive">{refusal}</div>}

      {rows.state === 'unknown' ? (
        rows.reason === 'never-read'
          ? <ListSkeleton label="subscriptions" rows={6} columns={['Business', 'Plan', 'Price', 'Status', 'Renews']} />
          : (
            <div className="rounded-lg border border-dashed border-border p-3.5 text-sm leading-relaxed text-muted-foreground">
              {rows.reason === 'not-permitted' ? 'This role cannot read subscriptions.' : 'Subscriptions could not be read just now, so this list is not "empty" — it is unknown.'}
              <div className="mt-2"><Button type="button" size="sm" variant="outline" onClick={() => { void load(applied); }}>Try again</Button></div>
            </div>
          )
      ) : rows.value.length === 0 ? (
        <span className="text-sm text-muted-foreground">{filtersActive ? 'No subscription matches these filters.' : 'No subscription has been created yet.'}</span>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>Business</TableHead><TableHead>Plan</TableHead><TableHead>Price</TableHead><TableHead>Status</TableHead><TableHead>Renews</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.value.map((r) => (
                  <TableRow key={r.subscriptionId}>
                    <TableCell>
                      <div className="text-sm font-semibold">{r.tenantName}</div>
                      <div className="font-mono text-[11px] text-muted-foreground">{r.tenantSlug} · {businessTypeOf(r.businessType).label}</div>
                    </TableCell>
                    <TableCell className="text-sm">{r.planName} v{r.planVersion}{r.planRetired && <span className="ml-1.5 rounded border border-border px-1 text-[11px] text-muted-foreground">retired</span>}</TableCell>
                    <TableCell className="font-mono text-xs">{money(r.priceMinor, r.currency)} / {r.billingPeriod === 'yearly' ? 'year' : 'month'}</TableCell>
                    <TableCell className="text-xs">{STATUS_WORDS[r.status] ?? r.status}{r.cancelAt !== null && r.status !== 'cancelled' ? ` · cancels ${r.cancelAt.slice(0, 10)}` : ''}</TableCell>
                    <TableCell className={`whitespace-nowrap font-mono text-xs ${r.status === 'past_due' || (r.daysToPeriodEnd >= 0 && r.daysToPeriodEnd <= 7 && (r.status === 'active' || r.status === 'trialing')) ? 'text-status-warn' : ''}`}>{renewalWords(r)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <span className="text-xs text-muted-foreground">{rows.value.length} shown{rows.value.length >= 200 ? ' (the first 200; narrow the filters to see others)' : ''}</span>
        </>
      )}
    </div>
  );
}
