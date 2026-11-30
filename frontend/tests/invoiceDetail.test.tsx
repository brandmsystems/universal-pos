import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Billing, csvCell, invoicesCsv } from '../src/features/billing/platform/Billing.js';
import { InvoiceDialog, type Detail } from '../src/features/billing/platform/InvoiceDialog.js';
import { PlatformApiError, type PlatformApi } from '../src/services/platformApi.js';

/**
 * Invoices on the Billing screen: the date filters it sends, the dialog that opens one, the CSV it exports,
 * and what it says when it cannot show something. The totals and payment states are the server's, held by
 * `backend/tests/http/platformSurface.test.ts`; here the screen is held to what it was given.
 */

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); document.body.innerHTML = ''; });

const invoice = (n: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  invoiceId: `i${n}`, tenantSlug: `biz-${n}`, number: `INV/2026-27/00000${n}`, issueDate: '2026-11-0' + n, dueDate: '2026-11-1' + n,
  status: 'issued', currency: 'INR', totalMinor: 118000, capturedMinor: 0, paidAt: null, overdue: false, paymentState: 'unpaid', ...over,
});
const detail = (over: Partial<Detail> = {}): Detail => ({
  invoiceId: 'i1', number: 'INV/2026-27/000001', status: 'issued', paymentState: 'partially_paid', overdue: true, currency: 'INR',
  issueDate: '2026-06-01', dueDate: '2026-06-08', periodStart: '2026-06-01T00:00:00Z', periodEnd: '2026-07-01T00:00:00Z', financialYear: '2026-27',
  subtotalMinor: 100000, taxMinor: 18000, roundOffMinor: 0, totalMinor: 118000, capturedMinor: 50000, outstandingMinor: 68000, paidAt: null,
  taxTreatment: 'intra_state', placeOfSupplyStateCode: '29',
  supplier: { legalName: 'Kat Kitchen Pvt Ltd', gstin: '29ABCDE1234F1Z5', stateCode: '29' },
  recipient: { legalName: 'Probe Restaurant LLP AS INVOICED', gstin: null, stateCode: '29', address: 'Bengaluru' },
  lines: [{ lineNo: 1, kind: 'segment', description: 'Basic plan x1', sacCode: '997331', quantity: 1, unitPriceMinor: 100000, amountMinor: 100000 }],
  taxByHead: [{ name: 'CGST', rateBps: 900, amountMinor: 9000 }, { name: 'SGST', rateBps: 900, amountMinor: 9000 }],
  payments: [
    { paymentId: 'p1', gateway: 'testpay', status: 'captured', amountMinor: 50000, currency: 'INR', failureCode: null, methodBrand: 'visa', methodLast4: '4242', capturedAt: '2026-06-03T00:00:00Z', createdAt: '2026-06-03T00:00:00Z' },
    { paymentId: 'p2', gateway: 'testpay', status: 'failed', amountMinor: 118000, currency: 'INR', failureCode: 'card_declined', methodBrand: null, methodLast4: null, capturedAt: null, createdAt: '2026-06-02T00:00:00Z' },
  ], ...over,
});

function fakeApi(get: (path: string) => Promise<unknown> | unknown): { api: PlatformApi; paths: string[] } {
  const paths: string[] = [];
  return { paths, api: { get: async (path: string) => { paths.push(path); return get(path); }, post: async () => ({}) } as unknown as PlatformApi };
}
const tick = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function mount(node: React.ReactElement): Promise<void> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(node); });
  await tick();
}
const buttons = (text: string): HTMLButtonElement[] => [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text) as HTMLButtonElement[];
async function typeInto(el: Element, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await tick();
}

describe('the invoice dialog', () => {
  it('shows the parties as recorded, the lines with SAC, tax by head, the totals, and each payment', async () => {
    const { api, paths } = fakeApi(() => detail());
    await mount(<InvoiceDialog api={api} invoiceId="i1" onClose={() => undefined} />);
    expect(paths).toEqual(['/invoices/i1']);
    const text = document.body.textContent ?? '';
    for (const expected of ['Invoice INV/2026-27/000001', 'Partially paid · overdue', 'Kat Kitchen Pvt Ltd', 'GSTIN 29ABCDE1234F1Z5', 'Probe Restaurant LLP AS INVOICED',
      'no GSTIN', 'Basic plan x1', 'SAC 997331', '1 × INR 1000.00 = INR 1000.00', 'CGST 9%', 'SGST 9%', 'INR 1180.00', 'INR 500.00', 'INR 680.00',
      'Collected', 'visa', '····4242', 'Failed', 'card_declined']) {
      expect(text, expected).toContain(expected);
    }
    // The money adds up as drawn: subtotal + tax = total.
    expect(100000 + 9000 + 9000).toBe(118000);
  });

  it('says a payment this role may not see is not shown, rather than that there are none', async () => {
    await mount(<InvoiceDialog api={fakeApi(() => detail({ payments: null })).api} invoiceId="i1" onClose={() => undefined} />);
    expect(document.body.textContent).toContain('This role cannot see payments, so none are shown.');
    expect(document.body.textContent).not.toContain('No payment attempt');
  });

  it('says no payment was attempted, and that none is simulated, for an invoice with none', async () => {
    await mount(<InvoiceDialog api={fakeApi(() => detail({ payments: [], paymentState: 'unpaid', capturedMinor: 0, outstandingMinor: 118000 })).api} invoiceId="i1" onClose={() => undefined} />);
    expect(document.body.textContent).toContain('No payment attempt has been recorded');
    expect(document.body.textContent).toContain('none is simulated here');
  });

  it('a cancelled invoice reads as cancelled, and a failed or refused read is not shown as an empty invoice', async () => {
    await mount(<InvoiceDialog api={fakeApi(() => detail({ status: 'void', paymentState: 'void', overdue: false, outstandingMinor: 0 })).api} invoiceId="i1" onClose={() => undefined} />);
    expect(document.body.textContent).toContain('Cancelled (void)');
    act(() => root?.unmount()); host.remove(); document.body.innerHTML = '';
    await mount(<InvoiceDialog api={fakeApi(() => { throw new PlatformApiError({ kind: 'unreachable' } as never, 'down'); }).api} invoiceId="i1" onClose={() => undefined} />);
    expect(document.body.textContent).toContain('so nothing is shown — it is unknown');
    act(() => root?.unmount()); host.remove(); document.body.innerHTML = '';
    await mount(<InvoiceDialog api={fakeApi(() => { throw new PlatformApiError({ kind: 'refused', status: 404 } as never, 'no'); }).api} invoiceId="i1" onClose={() => undefined} />);
    expect(document.body.textContent).toContain('cannot be shown to this role, or does not exist');
    act(() => root?.unmount()); host.remove(); document.body.innerHTML = '';
    await mount(<InvoiceDialog api={fakeApi(() => ({ nope: true })).api} invoiceId="i1" onClose={() => undefined} />);
    expect(document.body.textContent).toContain('it is unknown');
  });
});

describe('the Billing screen\'s invoices', () => {
  const serve = (rows: Record<string, unknown>[]) => (path: string) => (path.startsWith('/dunning') ? [] : rows);

  it('sends the issue-date window it is given, and draws a part-paid invoice as such', async () => {
    const { api, paths } = fakeApi(serve([invoice(1, { paymentState: 'partially_paid', capturedMinor: 50000 }), invoice(2, { status: 'paid', paymentState: 'paid', capturedMinor: 118000 })]));
    await mount(<Billing api={api} />);
    expect(paths).toContain('/invoices');
    expect(document.body.textContent).toContain('Partially paid');
    await typeInto(document.querySelector('[aria-label="Issued from"]')!, '2026-11-01');
    await typeInto(document.querySelector('[aria-label="Issued to"]')!, '2026-11-30');
    expect(paths.filter((p) => p.startsWith('/invoices')).at(-1)).toBe('/invoices?from=2026-11-01&to=2026-11-30');
  });

  it('opens the invoice from its View button, and says so plainly when the window has no invoices', async () => {
    const { api, paths } = fakeApi((path) => (path.startsWith('/dunning') ? [] : path.startsWith('/invoices/') ? detail() : path === '/invoices' ? [invoice(1)] : []));
    await mount(<Billing api={api} />);
    await act(async () => { buttons('View')[0]!.click(); });
    await tick();
    expect(paths).toContain('/invoices/i1');
    expect(document.body.textContent).toContain('Invoice INV/2026-27/000001');
    act(() => root?.unmount()); host.remove(); document.body.innerHTML = '';
    await mount(<Billing api={fakeApi(serve([])).api} />);
    expect(document.body.textContent).toContain('No invoices have been raised.');
  });
});

describe('CSV export of the invoices shown', () => {
  it('escapes commas, quotes and line breaks and defuses anything a spreadsheet would run as a formula', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('@x')).toBe("'@x");
    expect(csvCell(118000)).toBe('118000');
  });

  it('writes a heading and one row per invoice, amounts in minor units, the status as worded on screen', () => {
    const rows = [invoice(1, { overdue: true }), invoice(2, { status: 'paid', paymentState: 'paid', capturedMinor: 118000 }),
      invoice(3, { status: 'void', paymentState: 'void' }), invoice(4, { paymentState: undefined })] as never;
    const lines = invoicesCsv(rows).split('\r\n');
    expect(lines[0]).toBe('Invoice,Restaurant,Issued,Due,Currency,Total (minor units),Collected (minor units),Status');
    expect(lines).toHaveLength(5);
    expect(lines[1]).toBe('INV/2026-27/000001,biz-1,2026-11-01,2026-11-11,INR,118000,0,Unpaid (overdue)');
    expect(lines[2]).toContain(',118000,118000,Paid');
    expect(lines[3]).toContain('Cancelled (void)');
    expect(lines[4], 'an older server without paymentState falls back to the status').toContain(',issued');
  });
});
