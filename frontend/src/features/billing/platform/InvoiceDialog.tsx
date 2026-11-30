import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { PlatformApiError, type PlatformApi } from '../../../services/platformApi.js';
import { known, unknown, type Remote } from '../../../lib/remote.js';
import { Modal } from '../../../components/platform/kit.js';
import { money } from './Plans.js';
import { LinesSkeleton } from '@/components/ui/skeleton.js';
import { Button } from '@/components/ui/button.js';

/**
 * One invoice as the platform issued it: the parties as recorded on the document, its lines, the tax by head,
 * and what has been collected against it. Read from `GET /api/platform/invoices/:id`; nothing here is computed
 * beyond layout, and a payment this role may not see is "not shown", never "none".
 */

export interface Detail {
  readonly invoiceId: string; readonly number: string; readonly status: string; readonly paymentState: string;
  readonly overdue: boolean; readonly currency: string; readonly issueDate: string; readonly dueDate: string;
  readonly periodStart: string; readonly periodEnd: string; readonly financialYear: string;
  readonly subtotalMinor: number; readonly taxMinor: number; readonly roundOffMinor: number; readonly totalMinor: number;
  readonly capturedMinor: number; readonly outstandingMinor: number; readonly paidAt: string | null;
  readonly taxTreatment: string; readonly placeOfSupplyStateCode: string;
  readonly supplier: { readonly legalName: string; readonly gstin: string; readonly stateCode: string };
  readonly recipient: { readonly legalName: string; readonly gstin: string | null; readonly stateCode: string; readonly address: string };
  readonly lines: readonly { lineNo: number; kind: string; description: string; sacCode: string | null; quantity: number | null; unitPriceMinor: number | null; amountMinor: number }[];
  readonly taxByHead: readonly { name: string; rateBps: number; amountMinor: number }[];
  readonly payments: readonly { paymentId: string; gateway: string; status: string; amountMinor: number; currency: string; failureCode: string | null; methodBrand: string | null; methodLast4: string | null; capturedAt: string | null; createdAt: string }[] | null;
}

export const STATE_WORDS: Readonly<Record<string, string>> = {
  paid: 'Paid', partially_paid: 'Partially paid', unpaid: 'Unpaid', void: 'Cancelled (void)',
};
const PAYMENT_WORDS: Readonly<Record<string, string>> = {
  captured: 'Collected', failed: 'Failed', pending: 'Pending', refunded: 'Refunded',
};
const day = (iso: string): string => iso.slice(0, 10);
const isDetail = (value: unknown): value is Detail =>
  typeof value === 'object' && value !== null && Array.isArray((value as Detail).lines) && Array.isArray((value as Detail).taxByHead);

export function InvoiceDialog(props: { api: PlatformApi; invoiceId: string; onClose: () => void }): ReactElement {
  const [detail, setDetail] = useState<Remote<Detail>>(unknown<Detail>());

  useEffect(() => {
    let live = true;
    props.api.get<Detail>(`/invoices/${props.invoiceId}`)
      .then((value) => { if (live) setDetail(isDetail(value) ? known(value) : unknown<Detail>('read-failed')); })
      .catch((error: unknown) => {
        if (live) setDetail(unknown<Detail>(error instanceof PlatformApiError && error.failure.kind === 'refused'
          && (error.failure.status === 403 || error.failure.status === 404) ? 'not-permitted' : 'read-failed'));
      });
    return () => { live = false; };
  }, [props.api, props.invoiceId]);

  const d = detail.state === 'unknown' ? null : detail.value;
  const m = (minor: number): string => money(minor, d?.currency ?? 'INR');

  return (
    <Modal open wide title={d === null ? 'Invoice' : `Invoice ${d.number}`} onClose={props.onClose}
      description={d === null ? undefined : `${STATE_WORDS[d.paymentState] ?? d.status}${d.overdue ? ' · overdue' : ''} · issued ${day(d.issueDate)} · due ${day(d.dueDate)}`}
      footer={<Button type="button" variant="outline" onClick={props.onClose}>Close</Button>}>
      {detail.state === 'unknown' ? (
        detail.reason === 'never-read'
          ? <LinesSkeleton label="invoice" lines={6} />
          : (
            <span className="text-sm text-muted-foreground">
              {detail.reason === 'not-permitted'
                ? 'This invoice cannot be shown to this role, or does not exist.'
                : 'The invoice could not be read just now, so nothing is shown — it is unknown.'}
            </span>
          )
      ) : (
        <div className="flex flex-col gap-5">
          <section className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-0.5 text-sm">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-subtle-foreground">Issued by</span>
              <span className="font-semibold">{d!.supplier.legalName}</span>
              <span className="font-mono text-xs text-muted-foreground">GSTIN {d!.supplier.gstin} · state {d!.supplier.stateCode}</span>
            </div>
            <div className="flex flex-col gap-0.5 text-sm">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-subtle-foreground">Billed to (as recorded on the invoice)</span>
              <span className="font-semibold">{d!.recipient.legalName}</span>
              <span className="text-xs text-muted-foreground">{d!.recipient.address}</span>
              <span className="font-mono text-xs text-muted-foreground">{d!.recipient.gstin === null ? 'no GSTIN' : `GSTIN ${d!.recipient.gstin}`} · state {d!.recipient.stateCode}</span>
            </div>
          </section>

          <section className="flex flex-col gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-subtle-foreground">Lines · period {day(d!.periodStart)} to {day(d!.periodEnd)}</span>
            <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
              {d!.lines.map((l) => (
                <li key={l.lineNo} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2 text-sm">
                  <span>{l.description}{l.sacCode !== null && <span className="ml-2 font-mono text-[11px] text-muted-foreground">SAC {l.sacCode}</span>}</span>
                  <span className="font-mono text-xs tabular-nums">
                    {l.quantity !== null && l.unitPriceMinor !== null ? `${l.quantity} × ${m(l.unitPriceMinor)} = ` : ''}{m(l.amountMinor)}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="ml-auto flex w-full max-w-sm flex-col gap-1 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span className="font-mono tabular-nums">{m(d!.subtotalMinor)}</span></div>
            {d!.taxByHead.map((t) => (
              <div key={t.name} className="flex justify-between"><span className="text-muted-foreground">{t.name} {t.rateBps / 100}%</span><span className="font-mono tabular-nums">{m(t.amountMinor)}</span></div>
            ))}
            {d!.roundOffMinor !== 0 && <div className="flex justify-between"><span className="text-muted-foreground">Round off</span><span className="font-mono tabular-nums">{m(d!.roundOffMinor)}</span></div>}
            <div className="flex justify-between border-t border-border pt-1 font-semibold"><span>Total</span><span className="font-mono tabular-nums">{m(d!.totalMinor)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Collected</span><span className="font-mono tabular-nums">{m(d!.capturedMinor)}</span></div>
            <div className={`flex justify-between font-semibold ${d!.outstandingMinor > 0 && d!.overdue ? 'text-status-warn' : ''}`}><span>Outstanding</span><span className="font-mono tabular-nums">{m(d!.outstandingMinor)}</span></div>
          </section>

          <section className="flex flex-col gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-subtle-foreground">Payments</span>
            {d!.payments === null ? (
              <span className="text-sm text-muted-foreground">This role cannot see payments, so none are shown. That is different from there being none.</span>
            ) : d!.payments.length === 0 ? (
              <span className="text-sm text-muted-foreground">No payment attempt has been recorded against this invoice. Payments are recorded by the gateway integration; none is simulated here.</span>
            ) : (
              <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
                {d!.payments.map((p) => (
                  <li key={p.paymentId} className="flex flex-wrap items-baseline gap-x-3 py-1.5 text-sm">
                    <span className={p.status === 'failed' ? 'font-semibold text-destructive' : 'font-semibold'}>{PAYMENT_WORDS[p.status] ?? p.status}</span>
                    <span className="font-mono text-xs tabular-nums">{money(p.amountMinor, p.currency)}</span>
                    <span className="text-xs text-muted-foreground">{p.gateway}{p.methodBrand !== null ? ` · ${p.methodBrand}` : ''}{p.methodLast4 !== null ? ` ····${p.methodLast4}` : ''}</span>
                    <span className="font-mono text-xs text-muted-foreground">{day(p.capturedAt ?? p.createdAt)}</span>
                    {p.failureCode !== null && <span className="text-xs text-destructive">{p.failureCode}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}
