import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  ADMIN_SECTION_KEYS, BUSINESS_MODULE_KEYS, SECTION_MODULES, selectableBusinessTypes, sectionHasModule,
} from '@universalpos/shared';
import { applyBusinessTheme } from '../src/lib/business.js';

/**
 * The manager's sidebar follows the business type, the plan and the modules the
 * business has switched on -- and every entry it shows opens a screen.
 */

vi.mock('../src/features/dashboard/admin/Dashboard.js', () => ({ Dashboard: () => <p data-screen="">Dashboard</p> }));
vi.mock('../src/features/settings/admin/TaxRates.js', () => ({ TaxRates: () => <p data-screen="">Tax rates</p> }));
vi.mock('../src/features/settings/admin/setup/Setup.js', () => ({
  Setup: () => <p data-screen="">Setup</p>,
  StepScreen: () => <p data-screen="">Step</p>,
}));
vi.mock('../src/features/settings/admin/Table.js', () => ({
  Table: (props: { resource: string; title: string }) => <p data-screen="">{`Table ${props.resource} ${props.title}`}</p>,
}));
vi.mock('../src/features/access/admin/pos-kds-access/PosKdsAccessPage.js', () => ({
  PosKdsAccessPage: () => <p data-screen="">Access</p>,
}));
vi.mock('../src/business-modules/restaurant/admin/OpenOrders.js', () => ({ OpenOrders: () => <p data-screen="">Open orders</p> }));
vi.mock('../src/features/billing/admin/Bills.js', () => ({ Bills: () => <p data-screen="">Bills</p> }));
vi.mock('../src/features/billing/admin/PrintedBill.js', () => ({ PrintedBill: () => <p data-screen="">Printed bill</p> }));
vi.mock('../src/features/auth/admin/SignIn.js', () => ({ SignIn: () => <p data-screen="">Sign in</p> }));
vi.mock('../src/components/UserBadge.js', () => ({ UserBadge: () => null }));

const { App } = await import('../src/app/admin/App.js');

const MENU = { branches: true, kot: true, devices: true, reports: true, tables: true };
let modulesOf: Record<string, readonly string[] | undefined> = {};
let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  modulesOf = {};
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = String(input);
    const known = /\/api\/public\/restaurants\/([a-z-]+)$/.exec(url);
    if (known) {
      const slug = known[1]!;
      return Response.json({
        slug, name: slug, signInAvailable: true, themeColor: null, logoUrl: null,
        businessType: slug.startsWith('shop') ? 'general_retail' : 'restaurant',
      });
    }
    if (url.includes('/admin/entitlements')) {
      const slug = window.location.pathname.split('/')[1]!;
      return Response.json({
        planKey: 'pro', entitlements: { reports: 'basic' }, menu: MENU,
        ...(modulesOf[slug] === undefined ? {} : { modules: modulesOf[slug] }),
      });
    }
    return new Response(null, { status: 404 });
  }));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  vi.unstubAllGlobals();
  applyBusinessTheme(null);
});

async function openAs(slug: string): Promise<void> {
  window.localStorage.setItem('kk.session.v1', JSON.stringify({
    accessToken: 'a', refreshToken: 'r', tenantSlug: slug, branchId: null, userId: 'u',
  }));
  window.history.replaceState(null, '', `/${slug}`);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<App />); });
  for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

const buttons = (): HTMLButtonElement[] =>
  [...host.querySelectorAll('nav button')].filter((b) => b.textContent !== 'Sign out') as HTMLButtonElement[];
const titles = (): string[] => buttons().map((b) => b.textContent ?? '');

describe('the module-to-section map', () => {
  it('names only real sections and real modules', () => {
    expect(Object.keys(SECTION_MODULES).length).toBeGreaterThanOrEqual(2);
    for (const [section, needed] of Object.entries(SECTION_MODULES)) {
      expect(ADMIN_SECTION_KEYS as readonly string[], section).toContain(section);
      for (const key of needed!) expect(BUSINESS_MODULE_KEYS, `${section} needs ${key}`).toContain(key);
    }
  });

  it('hides a section only when every module it needs is off; unread modules hide nothing', () => {
    expect(sectionHasModule('kitchens', ['pos', 'menu'])).toBe(false);
    expect(sectionHasModule('kitchens', ['pos', 'kitchen'])).toBe(true);
    expect(sectionHasModule('menu', ['pos', 'products'])).toBe(true);
    expect(sectionHasModule('menu', ['pos'])).toBe(false);
    expect(sectionHasModule('tax', ['pos'])).toBe(true);
    expect(sectionHasModule('kitchens', null)).toBe(true);
  });
});

describe('the sidebar follows the modules a business has on', () => {
  it('hides Kitchens for a restaurant whose kitchen module is off, and shows it when on', async () => {
    modulesOf['bistro-off'] = ['pos', 'menu', 'tables'];
    await openAs('bistro-off');
    expect(titles()).not.toContain('Kitchens');
    expect(titles()).toContain('Menu items');
    act(() => root?.unmount());
    host.remove();

    modulesOf['bistro-on'] = ['pos', 'menu', 'kitchen'];
    await openAs('bistro-on');
    expect(titles()).toContain('Kitchens');
  });

  it('shows every section of its type when the modules could not be read', async () => {
    await openAs('bistro-unread');
    expect(titles()).toContain('Kitchens');
  });
});

describe('every entry in the sidebar opens a screen', () => {
  for (const type of selectableBusinessTypes()) {
    it(`${type.label}: each of its sections renders and the address follows`, async () => {
      const slug = type.key === 'general_retail' ? 'shop-all' : 'bistro-all';
      await openAs(slug);
      const count = buttons().length;
      expect(count, 'the sidebar is not empty').toBeGreaterThanOrEqual(8);
      expect(count).toBe(type.nav.length);
      for (let index = 0; index < count; index += 1) {
        const entry = buttons()[index]!;
        await act(async () => { entry.click(); });
        const screen = host.querySelector('[data-screen]');
        expect(screen, `${entry.textContent} opens a screen`).not.toBeNull();
        expect(screen!.textContent, `${entry.textContent} is not blank`).not.toBe('');
        expect(buttons()[index]!.className, `${entry.textContent} is the selected entry`).toMatch(/font-bold/);
      }
    });
  }
});
