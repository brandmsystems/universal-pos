import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import type { Api } from '../../../services/api.js';
import { ApiError } from '../../../services/api.js';
import { known, stale, unknown, type Remote } from '../../../lib/remote.js';
import { formatMinor, minorFrom } from '../../../lib/money.js';
import { LinesSkeleton } from '@/components/ui/skeleton.js';
import { EmptyNote, UnavailableNote, WidgetCard } from '../../../components/common/widgets.js';
import { useTerms } from '../../../lib/businessContext.js';

/**
 * Widgets that read the business's own records, drawn the same for every kind of
 * business: only the words (`terms`) change. Which tiles a business shows is decided in
 * Dashboard.tsx from the registry's `workflow`, never from a type's name.
 */

const inr = (minor: number): string => formatMinor(minorFrom(minor), 'INR');

interface HistoryBill {
  readonly billId: string;
  readonly billNo: number;
  readonly businessDate: string;
  readonly generatedAt: string;
  readonly status: 'open' | 'settled' | 'void';
  readonly payableMinor: number;
  readonly paidMinor: number;
}

interface BillHistory {
  readonly days: readonly { readonly bills: readonly HistoryBill[] }[];
}

const STATUS_WORDS: Readonly<Record<HistoryBill['status'], string>> = { open: 'Unpaid', settled: 'Paid', void: 'Void' };

function failure<T>(error: unknown, current: Remote<T>): Remote<T> {
  if (error instanceof ApiError && error.failure.kind === 'offline') return stale(current);
  return unknown<T>(error instanceof ApiError && error.failure.kind === 'refused' && error.failure.status === 403
    ? 'not-permitted' : 'read-failed');
}

/** The week's newest bills (invoices), newest first. A manager without `bill.view` loses this card only. */
export function RecentInvoices(props: { api: Api }): ReactElement {
  const terms = useTerms();
  const [bills, setBills] = useState<Remote<readonly HistoryBill[]>>(unknown<readonly HistoryBill[]>());
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const history = await props.api.get<BillHistory>('/admin/bills?period=week');
        const all = history.days.flatMap((day) => day.bills)
          .sort((a, b) => (a.generatedAt < b.generatedAt ? 1 : -1)).slice(0, 6);
        if (live) setBills(known(all));
      } catch (error) {
        if (live) setBills((current) => failure(error, current));
      }
    })();
    return () => { live = false; };
  }, [props.api]);

  return (
    <WidgetCard title="Recent invoices" hint={`The latest bills raised for ${terms.sales.toLowerCase()} this week.`}>
      {bills.state === 'unknown'
        ? bills.reason === 'never-read' ? <LinesSkeleton label="recent invoices" lines={4} /> : <UnavailableNote reason={bills.reason} />
        : bills.value.length === 0
          ? <EmptyNote>No bill has been raised this week.</EmptyNote>
          : (
            <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
              {bills.value.map((bill) => (
                <li key={bill.billId} className="flex items-center gap-3 py-2.5 text-sm">
                  <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">#{bill.billNo}</span>
                  <span className="min-w-0 grow truncate text-muted-foreground">{bill.businessDate}</span>
                  <span className="shrink-0 font-mono tabular-nums">{inr(bill.payableMinor)}</span>
                  <span className="w-14 shrink-0 text-right text-xs font-semibold text-muted-foreground">
                    {STATUS_WORDS[bill.status]}
                  </span>
                </li>
              ))}
            </ul>
          )}
    </WidgetCard>
  );
}

interface CatalogueRow { readonly status: string }
const CATALOGUE_WINDOW = 200;

/** How many of the business's items are on sale: dishes, frames, products -- whatever its words say. */
export function useCatalogue(api: Api): Remote<{ active: number; total: number; more: boolean }> {
  const [state, setState] = useState<Remote<{ active: number; total: number; more: boolean }>>(unknown());
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const read = await api.get<{ rows: readonly CatalogueRow[] }>(`/admin/menu/items?limit=${CATALOGUE_WINDOW}`);
        if (live) {
          setState(known({
            active: read.rows.filter((row) => row.status === 'active').length,
            total: read.rows.length,
            more: read.rows.length >= CATALOGUE_WINDOW,
          }));
        }
      } catch (error) {
        if (live) setState((current) => failure(error, current));
      }
    })();
    return () => { live = false; };
  }, [api]);
  return state;
}
