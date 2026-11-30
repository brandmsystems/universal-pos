import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BUSINESS_CATEGORY_ICONS, BUSINESS_TYPES, BUSINESS_TYPE_KEYS } from '@universalpos/shared';
import { BusinessCategories, ICONS, type Category } from '../src/features/settings/platform/BusinessCategories.js';
import { PlatformApiError, type PlatformApi } from '../src/services/platformApi.js';

/**
 * The Business categories screen. The server decides what may change (held by
 * `backend/tests/http/businessCategories.test.ts`); here the screen is held to its contract: it draws
 * the registry's list as sent, offers only the actions a role has and a type allows, asks before it
 * switches a type off, and shows the server's refusal.
 */

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); document.body.innerHTML = ''; });

const category = (key: keyof typeof BUSINESS_TYPES, over: Partial<Category> = {}): Category => {
  const type = BUSINESS_TYPES[key];
  const planned = type.status === 'planned';
  return {
    key, label: type.label, status: type.status, workflow: type.workflow, icon: type.icon, description: type.description,
    registryDescription: type.description, enabled: !planned, selectable: !planned, defaultModules: [...type.modules],
    registryModules: [...type.modules], modulesOverridden: false, businessCount: key === 'restaurant' ? 7 : 0, updatedAt: null, ...over,
  };
};
const ALL = (): Category[] => BUSINESS_TYPE_KEYS.map((key) => category(key));

interface Call { method: string; path: string; body?: unknown }
function fakeApi(opts: { rows?: Category[]; fail?: PlatformApiError } = {}): { api: PlatformApi; calls: Call[] } {
  const calls: Call[] = [];
  const api = {
    get: async (path: string) => { calls.push({ method: 'GET', path }); return opts.rows ?? ALL(); },
    patch: async (path: string, body: unknown) => {
      calls.push({ method: 'PATCH', path, body });
      if (opts.fail !== undefined) throw opts.fail;
      return {};
    },
  } as unknown as PlatformApi;
  return { api, calls };
}
const tick = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function show(api: PlatformApi, canEdit: boolean): Promise<void> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<BusinessCategories api={api} canEdit={canEdit} />); });
  await tick();
}
const buttons = (text: string): HTMLButtonElement[] => [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text) as HTMLButtonElement[];
const click = async (el: Element | undefined): Promise<void> => { expect(el, 'the control exists').toBeDefined(); await act(async () => { (el as HTMLElement).click(); }); await tick(); };
const rowOf = (label: string): HTMLElement => [...host.querySelectorAll('tbody tr')].find((r) => r.textContent?.includes(label)) as HTMLElement;

describe('the list', () => {
  it('draws every registry category once with its status, count and what a new business starts with', async () => {
    const { api, calls } = fakeApi();
    await show(api, true);
    expect(calls[0]).toEqual({ method: 'GET', path: '/business-categories' });
    expect(host.querySelectorAll('tbody tr')).toHaveLength(BUSINESS_TYPE_KEYS.length);
    expect(BUSINESS_TYPE_KEYS.length).toBeGreaterThanOrEqual(11);
    const restaurant = rowOf('Restaurant / Hotel').textContent!;
    expect(restaurant).toContain('Available');
    expect(restaurant).toContain('7');
    expect(restaurant).toContain('Allowed');
    expect(rowOf('General retail').textContent).toContain('Preview');
    for (const label of ['Optical shop', 'Gym / Fitness', 'Pharmacy', 'Electronics shop', 'Hardware shop']) {
      expect(rowOf(label).textContent, label).toContain('Planned');
      expect(rowOf(label).textContent, label).toContain('Not available');
    }
    expect(host.textContent).toContain('Adding a new kind of business is a product change');
  });

  it('every icon the registry and the picker use is one the screen can draw', () => {
    for (const key of BUSINESS_TYPE_KEYS) expect(ICONS[BUSINESS_TYPES[key].icon], key).toBeDefined();
    for (const icon of BUSINESS_CATEGORY_ICONS) expect(ICONS[icon], icon).toBeDefined();
    expect(Object.keys(ICONS).sort()).toEqual([...BUSINESS_CATEGORY_ICONS].sort());
  });

  it('marks a changed module list, and a switched-off type', async () => {
    const rows = ALL().map((c) => (c.key === 'general_retail' ? { ...c, enabled: false, selectable: false, defaultModules: ['pos'], modulesOverridden: true } : c));
    await show(fakeApi({ rows }).api, true);
    expect(rowOf('General retail').textContent).toContain('Switched off');
    expect(rowOf('General retail').textContent).toContain('(changed)');
  });

  it('draws a failed read as unknown, never as an empty list', async () => {
    const api = { get: async () => { throw new PlatformApiError({ kind: 'unreachable' } as never, 'down'); } } as unknown as PlatformApi;
    await show(api, true);
    expect(host.textContent).toContain('it is unknown');
    expect(host.querySelectorAll('tbody tr')).toHaveLength(0);
    const forbidden = { get: async () => { throw new PlatformApiError({ kind: 'refused', status: 403 } as never, 'no'); } } as unknown as PlatformApi;
    act(() => root?.unmount()); host.remove();
    await show(forbidden, false);
    expect(host.textContent).toContain('This role cannot read business categories.');
  });
});

describe('who may change what', () => {
  it('a role that can only read sees no action at all', async () => {
    await show(fakeApi().api, false);
    for (const label of ['Edit', 'Switch off', 'Switch on']) expect(buttons(label), label).toHaveLength(0);
  });

  it('a Super Admin gets Edit on every row, and Switch off only where the type is not merely planned', async () => {
    await show(fakeApi().api, true);
    expect(buttons('Edit')).toHaveLength(BUSINESS_TYPE_KEYS.length);
    const planned = BUSINESS_TYPE_KEYS.filter((k) => BUSINESS_TYPES[k].status === 'planned').length;
    expect(buttons('Switch off')).toHaveLength(BUSINESS_TYPE_KEYS.length - planned);
    expect(rowOf('Optical shop').textContent, 'a planned type cannot be switched on').not.toContain('Switch on');
  });
});

describe('switching a type off or on', () => {
  it('asks first, explains that existing businesses are not changed, and only then sends enabled:false', async () => {
    const { api, calls } = fakeApi();
    await show(api, true);
    await click([...rowOf('General retail').querySelectorAll('button')].find((b) => b.textContent === 'Switch off'));
    expect(calls.some((c) => c.method === 'PATCH'), 'nothing sent before the confirmation').toBe(false);
    expect(document.body.textContent).toContain('No new business can be created as General retail');
    expect(document.body.textContent).toContain('are not changed');
    await click(buttons('Switch off').at(-1));
    expect(calls.find((c) => c.method === 'PATCH')).toEqual({ method: 'PATCH', path: '/business-categories/general_retail', body: { enabled: false } });
    expect(document.body.textContent).toContain('switched off for new businesses');
  });

  it('shows the server\'s sentence when it refuses (the last available type)', async () => {
    const { api } = fakeApi({ fail: new PlatformApiError({ kind: 'refused', status: 400 } as never, 'at least one business type must stay available for new businesses.') });
    await show(api, true);
    await click([...rowOf('Restaurant').querySelectorAll('button')].find((b) => b.textContent === 'Switch off'));
    await click(buttons('Switch off').at(-1));
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('At least one business type must stay available for new businesses.');
  });
});

describe('editing', () => {
  it('sends the description, the icon, and null modules when the list is back on the registry\'s own', async () => {
    const { api, calls } = fakeApi();
    await show(api, true);
    await click([...rowOf('Pharmacy').querySelectorAll('button')].find((b) => b.textContent === 'Edit'));
    expect(document.body.textContent).toContain('Planned');
    expect(document.body.textContent).toContain('Adding a new kind'.slice(0, 0) + 'Modules a new Pharmacy starts with');
    const area = document.querySelector('#bc-desc') as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, '  Chemist and dispensary.  ');
      area.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(buttons('Save')[0]);
    expect(calls.find((c) => c.method === 'PATCH')).toEqual({
      method: 'PATCH', path: '/business-categories/pharmacy',
      body: { description: 'Chemist and dispensary.', icon: 'pill', defaultModules: null },
    });
  });

  it('sends the chosen module list when it differs from the registry\'s, and never lets the till be unticked', async () => {
    const { api, calls } = fakeApi();
    await show(api, true);
    await click([...rowOf('General retail').querySelectorAll('button')].find((b) => b.textContent === 'Edit'));
    const boxes = [...document.querySelectorAll('fieldset input[type="checkbox"]')] as HTMLInputElement[];
    const till = boxes.find((b) => b.parentElement?.textContent?.includes('(always on)'))!;
    expect(till.disabled).toBe(true);
    expect(till.checked).toBe(true);
    const returns = boxes.find((b) => b.parentElement?.textContent === 'Returns')!;
    expect(returns.checked).toBe(true);
    await click(returns);
    await click(buttons('Save')[0]);
    const body = calls.find((c) => c.method === 'PATCH')!.body as { defaultModules: string[] };
    expect(body.defaultModules).toContain('pos');
    expect(body.defaultModules).not.toContain('returns');
    expect(body.defaultModules.sort()).toEqual([...BUSINESS_TYPES.general_retail.modules].filter((m) => m !== 'returns').sort());
  });
});
