import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Subscriptions, queryFor, renewalWords, type Row } from '../src/features/billing/platform/Subscriptions.js';
import { TenantRecord } from '../src/features/tenants/platform/TenantRecord.js';
import { PlatformApiError, type PlatformApi } from '../src/services/platformApi.js';

/**
 * The Subscriptions screen and a business's platform record: the request each makes, what each draws from
 * the answer (price as sold, retired plans marked, usage "not reported" rather than zero), and what each
 * says when there is no answer. The numbers are the server's, held by `subscriptionsView.test.ts`.
 */

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); });

const row = (n: number, over: Partial<Row> = {}): Row => ({
  subscriptionId: `s${n}`, tenantId: `t${n}`, tenantName: `Business ${n}`, tenantSlug: `biz-${n}`, businessType: 'restaurant',
  tenantStatus: 'active', status: 'active', planKey: 'basic', planName: 'Basic', planRetired: false, planVersion: 1,
  priceMinor: 99900, currency: 'INR', billingPeriod: 'monthly', periodStart: '2026-11-01T00:00:00.000Z',
  periodEnd: '2026-12-15T00:00:00.000Z', cancelAt: null, daysToPeriodEnd: 15, ...over,
});

function fakeApi(get: (path: string) => Promise<unknown>): { api: PlatformApi; paths: string[] } {
  const paths: string[] = [];
  return { paths, api: { get: async (path: string) => { paths.push(path); return get(path); } } as unknown as PlatformApi };
}
const tick = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function mount(node: React.ReactElement): Promise<void> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(node); });
  await tick();
}
const button = (text: string): HTMLButtonElement | undefined => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const plans = [{ key: 'basic', name: 'Basic' }, { key: 'standard', name: 'Standard' }];
const answer = (rows: Row[]) => async (path: string) => (path === '/plans' ? plans : rows);

describe('renewal wording', () => {
  it('says when a subscription ends in plain words, never a guess', () => {
    const base = { status: 'active', periodEnd: '2026-12-15T00:00:00.000Z' };
    expect(renewalWords({ ...base, daysToPeriodEnd: 15 })).toBe('2026-12-15 (in 15 days)');
    expect(renewalWords({ ...base, daysToPeriodEnd: 1 })).toBe('2026-12-15 (in 1 day)');
    expect(renewalWords({ ...base, daysToPeriodEnd: 0 })).toBe('2026-12-15 (today)');
    expect(renewalWords({ ...base, daysToPeriodEnd: -3 })).toBe('2026-12-15 (3 days ago)');
    expect(renewalWords({ status: 'cancelled', periodEnd: '2026-12-15T00:00:00.000Z', daysToPeriodEnd: -3 })).toBe('ended 2026-12-15');
    expect(renewalWords({ status: 'expired', periodEnd: '2026-12-15T00:00:00.000Z', daysToPeriodEnd: 5 })).toBe('ended 2026-12-15');
  });
  it('queryFor sends only the filters that are set', () => {
    expect(queryFor({ status: '', plan: '', businessType: '', endingWithinDays: '' })).toBe('/subscriptions?limit=200');
    expect(queryFor({ status: 'active', plan: 'basic', businessType: 'salon', endingWithinDays: '30' }))
      .toBe('/subscriptions?limit=200&status=active&plan=basic&businessType=salon&endingWithinDays=30');
  });
});

describe('the Subscriptions screen', () => {
  it('draws each subscription with the plan version it was sold on, its price, status and renewal, and marks a retired plan', async () => {
    const { api, paths } = fakeApi(answer([
      row(1),
      row(2, { planKey: 'standard', planName: 'Standard', planRetired: true, planVersion: 3, priceMinor: 249900, status: 'past_due', daysToPeriodEnd: -2, periodEnd: '2026-11-28T00:00:00.000Z' }),
    ]));
    await mount(<Subscriptions api={api} />);
    expect(paths).toContain('/subscriptions?limit=200');
    const text = host.textContent ?? '';
    for (const expected of ['Business 1', 'biz-1 · Restaurant / Hotel', 'Basic v1', 'INR 999.00 / month', 'Active', '2026-12-15 (in 15 days)', 'Standard v3', 'retired', 'INR 2499.00 / month', 'Past due', '2026-11-28 (2 days ago)']) {
      expect(text, expected).toContain(expected);
    }
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(host.textContent).toContain('Only the Basic plan is sold');
    expect([...host.querySelectorAll('#sub-plan option')].map((o) => o.textContent)).toEqual(['Any plan', 'Basic', 'Standard']);
  });

  it('offers no way to put anyone on a plan: it is a list, with filters and nothing that writes', async () => {
    const { api } = fakeApi(answer([row(1)]));
    await mount(<Subscriptions api={api} />);
    expect([...host.querySelectorAll('button')].map((b) => b.textContent?.trim()).sort()).toEqual(['Apply']);
  });

  it('applies a filter and asks again', async () => {
    const { api, paths } = fakeApi(answer([row(1)]));
    await mount(<Subscriptions api={api} />);
    const select = host.querySelector('#sub-status') as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'trialing');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => { button('Apply')!.click(); });
    await tick();
    expect(paths.filter((p) => p.startsWith('/subscriptions')).at(-1)).toBe('/subscriptions?limit=200&status=trialing');
  });

  it('says "no subscription matches" for an empty answer, and unknown for a failed one, never mixing the two', async () => {
    await mount(<Subscriptions api={fakeApi(answer([])).api} />);
    expect(host.textContent).toContain('No subscription has been created yet.');
    act(() => root?.unmount()); host.remove();
    let fail = true;
    const { api } = fakeApi(async (path) => { if (path === '/plans') return plans; if (fail) throw new PlatformApiError({ kind: 'unreachable' } as never, 'down'); return [row(1)]; });
    await mount(<Subscriptions api={api} />);
    expect(host.textContent).toContain('it is unknown');
    expect(host.textContent).not.toContain('No subscription');
    fail = false;
    await act(async () => { button('Try again')!.click(); });
    await tick();
    expect(host.textContent).toContain('Business 1');
  });

  it('shows the server\'s sentence for a refused filter and the role message for a 403', async () => {
    const bad = fakeApi(async (path) => { if (path === '/plans') return plans; throw new PlatformApiError({ kind: 'refused', status: 400 } as never, 'unknown status "x".'); });
    await mount(<Subscriptions api={bad.api} />);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('unknown status "x".');
    act(() => root?.unmount()); host.remove();
    const forbidden = fakeApi(async (path) => { if (path === '/plans') return plans; throw new PlatformApiError({ kind: 'refused', status: 403 } as never, 'no'); });
    await mount(<Subscriptions api={forbidden.api} />);
    expect(host.textContent).toContain('This role cannot read subscriptions.');
  });
});

describe('a business\'s platform record', () => {
  const record = {
    modules: [{ key: 'pos', enabled: true, changedAt: 'x' }, { key: 'products', enabled: true, changedAt: 'x' }, { key: 'kitchen', enabled: false, changedAt: 'x' }],
    usage: [{ metric: 'branches', kind: 'level', value: 3, asOf: '2026-11-20' }, { metric: 'orders.created', kind: 'flow', value: 42, asOf: '2026-11-10' }],
    subscriptions: [
      { subscriptionId: 'a', status: 'active', planName: 'Basic', planKey: 'basic', planRetired: false, planVersion: 2, priceMinor: 250000, currency: 'INR', billingPeriod: 'monthly', periodStart: '2026-11-01T00:00:00Z', periodEnd: '2026-12-01T00:00:00Z', cancelledAt: null, daysToPeriodEnd: 1 },
      { subscriptionId: 'b', status: 'cancelled', planName: 'Standard', planKey: 'standard', planRetired: true, planVersion: 1, priceMinor: 100000, currency: 'INR', billingPeriod: 'yearly', periodStart: '2025-11-01T00:00:00Z', periodEnd: '2026-11-01T00:00:00Z', cancelledAt: 'x', daysToPeriodEnd: -29 },
    ],
  };
  const audit = { rows: [{ id: '1', occurredAt: '2026-11-29T09:30:00.000Z', actorEmail: 'admin@platform.test', action: 'tenant.edited' }], next: null };
  const serve = (path: string): Promise<unknown> | unknown => (path.includes('/detail') ? record : audit);

  it('shows only enabled modules, the latest usage worded as level or flow, the subscription history with each price, and recent audit', async () => {
    const { api, paths } = fakeApi(async (p) => serve(p));
    await mount(<TenantRecord api={api} tenantId="t1" />);
    expect(paths).toEqual(['/tenants/t1/detail', '/audit?tenant=t1&limit=8']);
    const text = host.textContent ?? '';
    expect(text).toContain('Products');
    expect(text).not.toContain('Kitchen');
    expect(text).toContain('Branches');
    expect(text).toContain('Orders opened (that day)');
    expect(text).toContain('as of 2026-11-20');
    expect(text).toContain('Basic v2');
    expect(text).toContain('INR 2500.00 / month');
    expect(text).toContain('Standard v1 (plan retired)');
    expect(text).toContain('INR 1000.00 / year');
    expect(text).toContain('tenant.edited');
    expect(text).toContain('admin@platform.test');
  });

  it('says "not reported yet" for no usage, which is different from zero', async () => {
    const { api } = fakeApi(async (p) => (p.includes('/detail') ? { ...record, usage: [] } : audit));
    await mount(<TenantRecord api={api} tenantId="t1" />);
    expect(host.textContent).toContain('Not reported yet');
    expect(host.textContent).not.toMatch(/Branches\s*0/);
  });

  it('an audit read this role may not make says so, and a failed record is unknown, not empty', async () => {
    const { api } = fakeApi(async (p) => {
      if (p.includes('/detail')) throw new PlatformApiError({ kind: 'unreachable' } as never, 'down');
      throw new PlatformApiError({ kind: 'refused', status: 403 } as never, 'no');
    });
    await mount(<TenantRecord api={api} tenantId="t1" />);
    expect(host.textContent).toContain('so this is unknown — not empty');
    expect(host.textContent).toContain('This role cannot read the audit log.');
    expect(host.textContent).not.toContain('No module is switched on');
  });

  it('survives an answer of the wrong shape without drawing a half-built record', async () => {
    const { api } = fakeApi(async (p) => (p.includes('/detail') ? { nope: true } : { nope: true }));
    await mount(<TenantRecord api={api} tenantId="t1" />);
    expect(host.textContent).toContain('so this is unknown — not empty');
  });
});
