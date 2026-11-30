import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotificationBell, NotificationsPage, unreadOf, type Notification } from '../src/features/notifications/platform/Notifications.js';
import { PlatformApiError, type PlatformApi } from '../src/services/platformApi.js';

/**
 * The notification bell and page. The feed is the server's; what is held here is the unread count, which
 * is kept per person in this browser, and the honesty of the failure states.
 */

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => { window.localStorage.clear(); });
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); });

const item = (n: number, over: Partial<Notification> = {}): Notification => ({
  id: `n${n}`, kind: 'tenant_registered', severity: 'info', title: `Title ${n}`, detail: `Detail ${n}`,
  occurredAt: `2026-11-${String(10 + n).padStart(2, '0')}T09:00:00.000Z`, tenantId: null, tenantName: null, ...over,
});
function fakeApi(get: () => Promise<unknown> | unknown): { api: PlatformApi; calls: string[] } {
  const calls: string[] = [];
  return { calls, api: { get: async (path: string) => { calls.push(path); return get(); } } as unknown as PlatformApi };
}
const tick = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function mount(node: React.ReactElement): Promise<void> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(node); });
  await tick();
}
const unreadBadge = (): string | null => host.querySelector('[data-testid="unread-count"]')?.textContent ?? null;
const button = (text: string): HTMLButtonElement | undefined => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;

describe('unreadOf', () => {
  it('everything is unread before the first "mark all as read", and only newer items after it', () => {
    const items = [item(1), item(2), item(3)];
    expect(unreadOf(items, '')).toHaveLength(3);
    expect(unreadOf(items, items[1]!.occurredAt).map((i) => i.id)).toEqual(['n3']);
    expect(unreadOf(items, '9999-01-01T00:00:00.000Z')).toEqual([]);
  });
});

describe('the bell', () => {
  it('asks for the feed, shows how many are unread, and says so in its label', async () => {
    const { api, calls } = fakeApi(() => [item(1), item(2), item(3)]);
    await mount(<NotificationBell api={api} userId="u1" onOpen={() => undefined} />);
    expect(calls).toEqual(['/notifications?limit=50']);
    expect(unreadBadge()).toBe('3');
    expect(host.querySelector('button')!.getAttribute('aria-label')).toBe('Notifications, 3 unread');
  });

  it('shows no badge when nothing is unread, and "99+" when there are many', async () => {
    window.localStorage.setItem('kk.platform.notifications.seen.v1.u1', JSON.stringify('9999-01-01T00:00:00.000Z'));
    await mount(<NotificationBell api={fakeApi(() => [item(1)]).api} userId="u1" onOpen={() => undefined} />);
    expect(unreadBadge()).toBeNull();
    expect(host.querySelector('button')!.getAttribute('aria-label')).toBe('Notifications, none unread');
    act(() => root?.unmount()); host.remove(); window.localStorage.clear();
    const many = Array.from({ length: 120 }, (_, i) => item(i % 20 + 1, { id: `m${i}` }));
    await mount(<NotificationBell api={fakeApi(() => many).api} userId="u1" onOpen={() => undefined} />);
    expect(unreadBadge()).toBe('99+');
  });

  it('opens the page when pressed', async () => {
    let opened = 0;
    await mount(<NotificationBell api={fakeApi(() => []).api} userId="u1" onOpen={() => { opened += 1; }} />);
    await act(async () => { host.querySelector('button')!.click(); });
    expect(opened).toBe(1);
  });

  it('says it could not be read, instead of showing "none unread", when the feed fails', async () => {
    const { api } = fakeApi(() => { throw new PlatformApiError({ kind: 'unreachable' } as never, 'down'); });
    await mount(<NotificationBell api={api} userId="u1" onOpen={() => undefined} />);
    expect(host.querySelector('button')!.getAttribute('aria-label')).toBe('Notifications (could not be read)');
    expect(unreadBadge()).toBeNull();
  });
});

describe('the page', () => {
  it('lists each item with its words, severity and time, flags the unread, and marks all read for this person only', async () => {
    const feed = [item(3, { severity: 'critical', title: 'Business restricted' }), item(2, { severity: 'attention' }), item(1)];
    await mount(<NotificationsPage api={fakeApi(() => feed).api} userId="u1" />);
    const text = host.textContent ?? '';
    for (const expected of ['Business restricted', 'Detail 3', 'Needs action', 'Attention', 'For information', '2026-11-13 09:00']) expect(text, expected).toContain(expected);
    expect(host.querySelectorAll('li')).toHaveLength(3);
    expect([...host.querySelectorAll('li')].filter((li) => li.textContent?.includes('New'))).toHaveLength(3);
    await act(async () => { button('Mark all as read')!.click(); });
    await tick();
    expect([...host.querySelectorAll('li')].filter((li) => li.textContent?.includes('New'))).toHaveLength(0);
    expect(button('Mark all as read')!.disabled).toBe(true);
    // Remembered for this person, in this browser, and not for another person.
    expect(JSON.parse(window.localStorage.getItem('kk.platform.notifications.seen.v1.u1')!)).toBeTruthy();
    expect(window.localStorage.getItem('kk.platform.notifications.seen.v1.u2')).toBeNull();
  });

  it('marking read in the page updates a bell shown at the same time', async () => {
    const { api } = fakeApi(() => [item(1), item(2)]);
    await mount(<><NotificationBell api={api} userId="u1" onOpen={() => undefined} /><NotificationsPage api={api} userId="u1" /></>);
    expect(unreadBadge()).toBe('2');
    await act(async () => { button('Mark all as read')!.click(); });
    await tick();
    expect(unreadBadge()).toBeNull();
  });

  it('says there is nothing to report only when the server said so, and "unknown" when it could not', async () => {
    await mount(<NotificationsPage api={fakeApi(() => []).api} userId="u1" />);
    expect(host.textContent).toContain('Nothing needs attention in the last 30 days.');
    act(() => root?.unmount()); host.remove();
    let fail = true;
    const { api } = fakeApi(() => { if (fail) throw new PlatformApiError({ kind: 'unreachable' } as never, 'down'); return [item(1)]; });
    await mount(<NotificationsPage api={api} userId="u1" />);
    expect(host.textContent).toContain('it is unknown');
    expect(host.textContent).not.toContain('Nothing needs attention');
    fail = false;
    await act(async () => { button('Try again')!.click(); });
    await tick();
    expect(host.textContent).toContain('Title 1');
  });

  it('says plainly when the role may not read it', async () => {
    const { api } = fakeApi(() => { throw new PlatformApiError({ kind: 'refused', status: 403 } as never, 'no'); });
    await mount(<NotificationsPage api={api} userId="u1" />);
    expect(host.textContent).toContain('This role cannot read notifications.');
  });

  it('survives an answer of the wrong shape as unknown, not as an empty feed', async () => {
    await mount(<NotificationsPage api={fakeApi(() => ({ nope: true })).api} userId="u1" />);
    expect(host.textContent).toContain('it is unknown');
  });
});
