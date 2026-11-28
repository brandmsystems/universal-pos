import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BUSINESS_TYPES } from '@universalpos/shared';
import type { Api } from '../src/services/api.js';
import { ApiError } from '../src/services/api.js';
import { BusinessProvider } from '../src/lib/businessContext.js';
import { Dashboard } from '../src/features/dashboard/admin/Dashboard.js';

/**
 * The Business Admin dashboard draws the same cards for every business and changes
 * only its words and which tiles it shows, from the registry's `workflow`. Every
 * figure is read from the API; a read that fails is said, never drawn as a zero.
 */

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
});

const SUMMARY = { orders: 12, coversServed: 30, netMinor: 250000, averageTicketMinor: 20833 };
const SALES = {
  summary: SUMMARY,
  dimensions: {
    hour: [],
    item: [
      { key: 'a', label: 'Blue Pen', netMinor: 90000, quantitySold: 40 },
      { key: 'b', label: 'Notebook', netMinor: 60000, quantitySold: 15 },
    ],
  },
  payments: [],
  comparison: null,
  caveats: [],
};
const BILLS = {
  days: [{ bills: [
    { billId: 'b1', billNo: 41, businessDate: '2026-11-27', generatedAt: '2026-11-27T10:00:00Z', status: 'settled', payableMinor: 12000, paidMinor: 12000 },
    { billId: 'b2', billNo: 42, businessDate: '2026-11-28', generatedAt: '2026-11-28T09:00:00Z', status: 'open', payableMinor: 5000, paidMinor: 0 },
  ] }],
};
const ITEMS = { rows: [{ status: 'active' }, { status: 'active' }, { status: 'archived' }] };

function fakeApi(overrides: Record<string, () => unknown> = {}): Api {
  const routes: Record<string, () => unknown> = {
    '/admin/reports/sales': () => SALES,
    '/admin/reports/exception': () => ({ anomalies: [] }),
    '/admin/bills': () => BILLS,
    '/admin/menu/items': () => ITEMS,
    ...overrides,
  };
  return {
    get: async (path: string) => {
      const handler = routes[path.split('?')[0]!];
      if (handler === undefined) throw new Error(`unexpected ${path}`);
      return handler();
    },
  } as unknown as Api;
}

async function show(type: keyof typeof BUSINESS_TYPES, api: Api): Promise<string> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<BusinessProvider type={BUSINESS_TYPES[type]}><Dashboard api={api} /></BusinessProvider>);
  });
  for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return host.textContent ?? '';
}

describe('Business Admin dashboard', () => {
  it('a restaurant sees orders and covers, in restaurant words', async () => {
    const text = await show('restaurant', fakeApi());
    expect(text).toContain('Orders');
    expect(text).toContain('Covers');
    expect(text).toContain('Average order');
    expect(text).toContain('Top dishes');
    expect(text).not.toContain('Dishes sold');
  });

  it('a shop sees sales and units sold instead of covers, in shop words, from the item report', async () => {
    const text = await show('general_retail', fakeApi());
    expect(text).not.toContain('Covers');
    expect(text).toContain('Sales');
    expect(text).toContain('Average sale');
    expect(text).toContain('Products sold');
    // 40 + 15 units, summed from the report rather than invented.
    expect(text).toContain('55');
    expect(text).toContain('Top products');
  });

  it('shows the catalogue count with its archived remainder, and the recent invoices newest first', async () => {
    const text = await show('general_retail', fakeApi());
    expect(text).toContain('1 archived');
    expect(text).toContain('Recent invoices');
    expect(text.indexOf('#42')).toBeGreaterThan(-1);
    expect(text.indexOf('#42')).toBeLessThan(text.indexOf('#41'));
    expect(text).toContain('Unpaid');
    expect(text).toContain('Paid');
  });

  it('says so when no bill has been raised, rather than showing a blank card', async () => {
    const text = await show('restaurant', fakeApi({ '/admin/bills': () => ({ days: [] }) }));
    expect(text).toContain('No bill has been raised this week.');
  });

  it('a failed invoices read says it could not be read, and never draws zero invoices', async () => {
    const failure = (): never => { throw new ApiError({ kind: 'refused', status: 500, code: 'x', retryable: false } as never, 'refused'); };
    const text = await show('restaurant', fakeApi({ '/admin/bills': failure }));
    expect(text).toContain('Could not be read just now.');
    expect(text).not.toContain('No bill has been raised');
    // The money tiles still draw: one failing card does not take the dashboard down.
    expect(text).toContain('Net sales');
  });

  it('a sign-in without bill.view loses only the invoices card', async () => {
    const forbidden = (): never => { throw new ApiError({ kind: 'refused', status: 403, code: 'forbidden', retryable: false } as never, 'refused'); };
    const text = await show('general_retail', fakeApi({ '/admin/bills': forbidden }));
    expect(text).toContain('This sign-in cannot read this.');
    expect(text).toContain('Products sold');
  });
});
