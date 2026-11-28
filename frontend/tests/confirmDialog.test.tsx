import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PlatformApi } from '../src/services/platformApi.js';
import { Plans } from '../src/features/billing/platform/Plans.js';

/**
 * Taking a plan out of sale changes what every future client can buy, so it asks first:
 * nothing is sent until the confirm button is pressed, and Cancel changes nothing.
 */

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
});

const PLAN = {
  planId: 'p1', key: 'basic', name: 'Basic', description: null, status: 'active',
  versions: [{
    planVersionId: 'v1', version: 1, priceMinor: 99900, currency: 'INR', billingPeriod: 'monthly',
    publishedAt: '2026-01-01T00:00:00Z', liveSubscriptions: 2, features: {}, limits: {},
  }],
};

async function mount(posts: { path: string; body: unknown }[]): Promise<void> {
  const api = {
    get: async () => [PLAN],
    post: async (path: string, body: unknown) => { posts.push({ path, body }); return {}; },
  } as unknown as PlatformApi;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<Plans api={api} canPublish />); });
  for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

const button = (label: string): HTMLButtonElement =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement;

describe('Deactivating a plan', () => {
  it('asks first, sends nothing on Cancel, and sends the change only when confirmed', async () => {
    const posts: { path: string; body: unknown }[] = [];
    await mount(posts);

    await act(async () => { button('Deactivate').click(); });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Deactivate Basic?');
    expect(document.body.textContent).toContain('Clients already on it keep it');
    expect(posts, 'opening the dialog changes nothing').toEqual([]);

    await act(async () => { button('Cancel').click(); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(posts, 'Cancel changes nothing').toEqual([]);

    await act(async () => { button('Deactivate').click(); });
    const confirm = [...document.querySelectorAll('[role="dialog"] button')]
      .find((b) => b.textContent === 'Deactivate') as HTMLButtonElement;
    await act(async () => { confirm.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(posts).toEqual([{ path: '/plans/p1/status', body: { status: 'retired' } }]);
    expect(document.querySelector('[role="dialog"]'), 'the dialog closes once done').toBeNull();
  });
});
