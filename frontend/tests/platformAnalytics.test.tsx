import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Analytics, csvCell, csvOf, queryFor, type Overview } from '../src/features/dashboard/platform/Analytics.js';
import { PlatformApiError, type PlatformApi } from '../src/services/platformApi.js';

/**
 * The Analytics page: the request it makes, what it draws from the answer, and what it says when
 * there is no answer. The numbers themselves are the server's (held by `platformSurface.test.ts`).
 */

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); });

const overview = (over: Partial<Overview> = {}): Overview => ({
  generatedAt: '2026-11-30T10:00:00.000Z', range: { from: '2025-12', to: '2026-11' },
  tenants: {
    total: 7,
    byStatus: [{ key: 'active', count: 4 }, { key: 'past_due', count: 2 }, { key: 'deactivated', count: 1 }],
    byBusinessType: [{ key: 'restaurant', count: 6 }, { key: 'general_retail', count: 1 }],
    registrationsByMonth: [{ key: '2026-10', count: 0 }, { key: '2026-11', count: 3 }],
  },
  platformUsers: { total: 5, active: 4, byRole: [{ key: 'super_admin', count: 1 }, { key: 'sales', count: 4 }] },
  subscriptions: {
    byStatus: [{ key: 'active', count: 5 }], byPlan: [{ key: 'basic', count: 4 }, { key: 'standard', count: 1 }],
    withoutSubscription: 2, renewalsWithin7Days: 1, renewalsWithin30Days: 3, lapsed: 1,
  },
  billing: [{ currency: 'INR', invoices: 2, invoicedMinor: 236000, collectedMinor: 118000, outstandingMinor: 118000, overdueMinor: 118000 }],
  ...over,
});

function fakeApi(get: (path: string) => Promise<unknown>): { api: PlatformApi; paths: string[] } {
  const paths: string[] = [];
  return { paths, api: { get: async (path: string) => { paths.push(path); return get(path); } } as unknown as PlatformApi };
}

async function show(api: PlatformApi): Promise<void> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<Analytics api={api} />); });
  for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const click = async (el: Element | undefined): Promise<void> => { await act(async () => { (el as HTMLElement).click(); }); };
const button = (text: string): HTMLButtonElement | undefined =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

const answer = (o: Overview) => async (path: string) => (path === '/plans' ? [{ key: 'basic', name: 'Basic' }, { key: 'standard', name: 'Standard' }] : o);

describe('queryFor', () => {
  it('sends only the filters that are set', () => {
    expect(queryFor({ from: '', to: '', businessType: '', status: '', plan: '' })).toBe('/analytics/overview');
    const q = new URLSearchParams(queryFor({ from: '2026-01-01', to: '', businessType: 'salon', status: 'active', plan: 'basic' }).split('?')[1]);
    expect(Object.fromEntries(q)).toEqual({ from: '2026-01-01', businessType: 'salon', status: 'active', plan: 'basic' });
  });
});

describe('CSV export', () => {
  it('escapes commas, quotes and line breaks, and defuses a cell a spreadsheet would run as a formula', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=HYPERLINK("http://evil")')).toBe('"\'=HYPERLINK(""http://evil"")"');
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell(42)).toBe('42');
  });

  it('writes one row per figure, with the registry label for a business type and a heading row', () => {
    const lines = csvOf(overview()).split('\r\n');
    expect(lines[0]).toBe('Section,Item,Value');
    expect(lines).toContain('Businesses,Total,7');
    expect(lines).toContain('Businesses by type,Restaurant / Hotel,6');
    expect(lines).toContain('Businesses by status,Past due,2');
    expect(lines).toContain('Subscriptions,Lapsed,1');
    expect(lines).toContain('Billing INR,Overdue (minor units),118000');
    expect(lines.length, 'every figure is a row').toBeGreaterThan(20);
  });
});

describe('the Analytics page', () => {
  it('draws the figures the server sent, with money per currency and months as given', async () => {
    const { api, paths } = fakeApi(answer(overview()));
    await show(api);
    expect(paths).toContain('/analytics/overview');
    const text = host.textContent ?? '';
    for (const expected of ['Businesses', '7', 'Restricted', 'Renewing in 30 days', 'Registrations by month', '2026-11', 'Restaurant / Hotel', 'INR 1180.00', 'Past due']) {
      expect(text, expected).toContain(expected);
    }
    // Only a filter's options need /plans; the page shows the plans' names in the filter.
    expect([...host.querySelectorAll('#an-plan option')].map((o) => o.textContent)).toEqual(['Any plan', 'Basic', 'Standard']);
    // Each tile's value is the server's count for that status, and Restricted adds up the non-serving ones.
    const tile = (label: string): string => [...host.querySelectorAll('span')].find((x) => x.textContent === label)!.parentElement!.querySelectorAll('span')[1]!.textContent!;
    expect(tile('Businesses')).toBe('7');
    expect(tile('Active')).toBe('4');
    expect(tile('Past due')).toBe('2');
    expect(tile('Restricted'), 'one deactivated business').toBe('1');
    expect(tile('Lapsed')).toBe('1');
  });

  it('says "no invoice" for an empty billing list instead of drawing zero money', async () => {
    const { api } = fakeApi(answer(overview({ billing: [] })));
    await show(api);
    expect(host.textContent).toContain('No invoice has been issued in this window.');
    expect(host.textContent).not.toContain('INR 0');
  });

  it('applies the chosen filters and asks again', async () => {
    const { api, paths } = fakeApi(answer(overview()));
    await show(api);
    const select = host.querySelector('#an-type') as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'general_retail');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await click(button('Apply'));
    for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(paths.filter((p) => p.startsWith('/analytics')).at(-1)).toBe('/analytics/overview?businessType=general_retail');
  });

  it('draws a failed read as UNKNOWN, never as an empty estate, and recovers on retry', async () => {
    let fail = true;
    const { api } = fakeApi(async (path) => {
      if (path === '/plans') return [];
      if (fail) throw new PlatformApiError({ kind: 'unreachable' } as never, 'down');
      return overview();
    });
    await show(api);
    expect(host.textContent).toContain('it is unknown');
    expect(host.textContent).not.toContain('Registrations by month');
    expect(button('Export CSV'), 'nothing to export without an answer').toBeUndefined();
    fail = false;
    await click(button('Try again'));
    for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(host.textContent).toContain('Registrations by month');
    expect(button('Export CSV')).toBeDefined();
  });

  it('says plainly when the role may not read it, and shows the server\'s sentence for a refused filter', async () => {
    const forbidden = fakeApi(async (path) => { if (path === '/plans') return []; throw new PlatformApiError({ kind: 'refused', status: 403 } as never, 'no'); });
    await show(forbidden.api);
    expect(host.textContent).toContain('This role cannot read platform analytics.');
    act(() => root?.unmount()); host.remove();

    const bad = fakeApi(async (path) => { if (path === '/plans') return []; throw new PlatformApiError({ kind: 'refused', status: 400 } as never, 'the range may cover at most 36 months.'); });
    await show(bad.api);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('the range may cover at most 36 months.');
  });
});
