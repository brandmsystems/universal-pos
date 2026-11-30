import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AuditLogs, queryFor, type AuditRow } from '../src/features/audit/platform/AuditLogs.js';
import { PlatformApiError, type PlatformApi } from '../src/services/platformApi.js';

/**
 * The Audit Logs page: what it asks for, what it draws, and what it says when the read fails.
 * The server's own rules (no before/after, filters, paging, who may read) are held by
 * `backend/tests/http/moduleGates.test.ts`; here the page is held to the contract it reads.
 */

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); });

const row = (n: number, over: Partial<AuditRow> = {}): AuditRow => ({
  id: `id-${n}`, occurredAt: `2026-11-${String(30 - n).padStart(2, '0')}T10:00:00.000Z`, actorEmail: `admin${n}@platform.test`,
  actorRole: 'super_admin', action: 'tenant.edited', targetType: 'tenant', targetId: `t-${n}`, tenantId: `t-${n}`,
  tenantName: `Business ${n}`, ip: '10.0.0.7', requestId: `req-${n}`, changedFields: ['name', 'timezone'], ...over,
});

function fakeApi(get: (path: string) => Promise<unknown>): { api: PlatformApi; paths: string[] } {
  const paths: string[] = [];
  const api = {
    get: async (path: string) => { paths.push(path); return get(path); },
  } as unknown as PlatformApi;
  return { api, paths };
}

async function show(api: PlatformApi): Promise<void> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<AuditLogs api={api} />); });
  for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const click = async (el: Element): Promise<void> => { await act(async () => { (el as HTMLElement).click(); }); };
const button = (text: string): HTMLButtonElement =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement;

describe('queryFor builds the request the server expects', () => {
  it('asks for a page with no filters, then adds each filter that is set', () => {
    expect(queryFor({ actor: '', action: '', from: '', to: '' }, null)).toBe('/audit?limit=50');
    const q = new URLSearchParams(queryFor({ actor: ' ann ', action: 'tenant.', from: '2026-11-01', to: '2026-11-30' }, 'CUR').split('?')[1]);
    expect(q.get('actor')).toBe('ann');
    expect(q.get('action')).toBe('tenant.');
    expect(q.get('cursor')).toBe('CUR');
    const from = new Date(q.get('from')!);
    const to = new Date(q.get('to')!);
    // 1 Nov to the start of 1 Dec: 30 days, so the To day (30 Nov) is included.
    expect(Math.round((to.getTime() - from.getTime()) / 86_400_000)).toBe(30);
  });
});

describe('the Audit Logs page', () => {
  it('draws each event with who, role, action, business, fields, address and "Recorded"', async () => {
    const { api, paths } = fakeApi(async () => ({ rows: [row(1), row(2, { actorRole: 'support', tenantName: null, changedFields: [], ip: null })], next: null }));
    await show(api);
    expect(paths).toEqual(['/audit?limit=50']);
    const text = host.textContent ?? '';
    for (const expected of ['admin1@platform.test', 'Super Admin', 'tenant.edited', 'Business 1', 'name, timezone', '10.0.0.7', 'Support']) {
      expect(text).toContain(expected);
    }
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(text).toContain('Recorded');
    expect(text).toContain('2 shown — that is every event for this filter');
    expect(button('Load more'), 'no further page').toBeUndefined();
  });

  it('loads the next page with the cursor and appends it', async () => {
    const { api, paths } = fakeApi(async (path) => (path.includes('cursor=NEXT')
      ? { rows: [row(3)], next: null }
      : { rows: [row(1), row(2)], next: 'NEXT' }));
    await show(api);
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2);
    await click(button('Load more'));
    expect(paths[1]).toContain('cursor=NEXT');
    expect(host.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(host.textContent).toContain('Business 3');
    expect(button('Load more')).toBeUndefined();
  });

  it('applies the filters it is given and asks again from the first page', async () => {
    const { api, paths } = fakeApi(async () => ({ rows: [row(1)], next: null }));
    await show(api);
    const actor = host.querySelector('#audit-actor') as HTMLInputElement;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(actor, 'ann');
      actor.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button('Apply'));
    for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(paths.at(-1)).toBe('/audit?limit=50&actor=ann');
    expect(paths.at(-1)).not.toContain('cursor');
  });

  it('says "no events match" for an empty answer, which is different from an unreadable one', async () => {
    const { api } = fakeApi(async () => ({ rows: [], next: null }));
    await show(api);
    expect(host.textContent).toContain('No events have been recorded yet.');
  });

  it('draws a failed read as UNKNOWN with a retry, never as an empty list', async () => {
    let fail = true;
    const { api } = fakeApi(async () => {
      if (fail) throw new PlatformApiError({ kind: 'unreachable' } as never, 'network down');
      return { rows: [row(1)], next: null };
    });
    await show(api);
    expect(host.textContent).toContain('is unknown');
    expect(host.textContent).not.toContain('No events');
    expect(host.querySelectorAll('tbody tr')).toHaveLength(0);
    fail = false;
    await click(button('Try again'));
    for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
  });

  it('says plainly when the role may not read it (403) and shows the server\'s sentence for a bad filter (400)', async () => {
    const forbidden = fakeApi(async () => { throw new PlatformApiError({ kind: 'refused', status: 403 } as never, 'no'); });
    await show(forbidden.api);
    expect(host.textContent).toContain('This role cannot read the audit log.');
    act(() => root?.unmount()); host.remove();

    const bad = fakeApi(async () => { throw new PlatformApiError({ kind: 'refused', status: 400 } as never, 'from must be a date or a timestamp.'); });
    await show(bad.api);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('from must be a date or a timestamp.');
  });

  it('never asks for, or draws, a before or after image', async () => {
    const withImages = { ...row(1), before: { secret: 'x' }, after: { secret: 'y' } };
    const { api } = fakeApi(async () => ({ rows: [withImages], next: null }));
    await show(api);
    expect(host.textContent).not.toContain('secret');
  });
});
