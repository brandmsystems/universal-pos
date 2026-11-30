import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { Bell } from 'lucide-react';
import { PlatformApiError, type PlatformApi } from '../../../services/platformApi.js';
import { createStore } from '../../../services/storage.js';
import { known, stale, unknown, type Remote } from '../../../lib/remote.js';
import { ListSkeleton } from '../../../components/platform/skeletons.js';
import { Button } from '@/components/ui/button.js';

/**
 * The staff notification centre: a bell with an unread count, and a page with the whole feed.
 *
 * The feed is the server's (`GET /api/platform/notifications`): statements about records that already
 * exist, filtered to what this role may read. "Unread" is kept HERE, per person and per browser, as the
 * time up to which they have read; the server stores no read state. A feed that cannot be read is drawn
 * as unknown, never as "nothing to report".
 */

export interface Notification {
  readonly id: string; readonly kind: string; readonly severity: 'info' | 'attention' | 'critical';
  readonly title: string; readonly detail: string; readonly occurredAt: string;
  readonly tenantId: string | null; readonly tenantName: string | null;
}

const SEEN_EVENT = 'universalpos:notifications-seen';
const POLL_MS = 60_000;
const storeKey = (userId: string): string => `platform.notifications.seen.v1.${userId}`;
const store = createStore();

function readSeen(userId: string): string {
  const value = store.get<string>(storeKey(userId));
  return typeof value === 'string' ? value : '';
}

/** The items newer than the last "mark all as read". Before the first one, everything in the feed is unread. */
export function unreadOf(items: readonly Notification[], seenUpTo: string): readonly Notification[] {
  return items.filter((item) => item.occurredAt > seenUpTo);
}

export function useNotifications(api: PlatformApi, userId: string): {
  feed: Remote<readonly Notification[]>; unread: readonly Notification[]; markAllRead: () => void; reload: () => Promise<void>;
} {
  const [feed, setFeed] = useState<Remote<readonly Notification[]>>(unknown<readonly Notification[]>());
  const [seenUpTo, setSeenUpTo] = useState(() => readSeen(userId));

  const reload = useCallback(async (): Promise<void> => {
    try {
      const value = await api.get<readonly Notification[]>('/notifications?limit=50');
      setFeed(Array.isArray(value) ? known(value) : unknown<readonly Notification[]>('read-failed'));
    } catch (error) {
      setFeed((current) => (error instanceof PlatformApiError && error.failure.kind === 'offline' ? stale(current)
        : unknown<readonly Notification[]>(error instanceof PlatformApiError && error.failure.kind === 'refused'
          && error.failure.status === 403 ? 'not-permitted' : 'read-failed')));
    }
  }, [api]);

  useEffect(() => {
    void reload();
    const timer = window.setInterval(() => { void reload(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [reload]);

  // The bell and the page each hold this hook; marking read in one updates the other.
  useEffect(() => {
    const onSeen = (): void => setSeenUpTo(readSeen(userId));
    window.addEventListener(SEEN_EVENT, onSeen);
    return () => window.removeEventListener(SEEN_EVENT, onSeen);
  }, [userId]);

  const unread = useMemo(() => (feed.state === 'unknown' ? [] : unreadOf(feed.value, seenUpTo)), [feed, seenUpTo]);

  const markAllRead = useCallback((): void => {
    if (feed.state === 'unknown') return;
    // Up to the newest item, which for an ending subscription is a date in the future.
    const newest = feed.value.reduce((latest, item) => (item.occurredAt > latest ? item.occurredAt : latest), new Date().toISOString());
    store.set(storeKey(userId), newest);
    setSeenUpTo(newest);
    window.dispatchEvent(new Event(SEEN_EVENT));
  }, [feed, userId]);

  return { feed, unread, markAllRead, reload };
}

export function NotificationBell(props: { api: PlatformApi; userId: string; onOpen: () => void }): ReactElement {
  const { feed, unread } = useNotifications(props.api, props.userId);
  const count = unread.length;
  const label = feed.state === 'unknown'
    ? 'Notifications (could not be read)'
    : count === 0 ? 'Notifications, none unread' : `Notifications, ${count} unread`;
  return (
    <button type="button" onClick={props.onOpen} aria-label={label} title={label}
      className="relative inline-flex size-9 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
      <Bell className="size-4" />
      {count > 0 && (
        <span data-testid="unread-count" className="absolute -right-1.5 -top-1.5 flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold leading-4 text-white">
          {count > 99 ? '99+' : count}
        </span>
      )}
      {feed.state === 'unknown' && feed.reason !== 'never-read' && (
        <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-status-warn" />
      )}
    </button>
  );
}

const SEVERITY_TONE: Readonly<Record<string, string>> = {
  critical: 'border-l-destructive', attention: 'border-l-status-warn', info: 'border-l-border',
};
const SEVERITY_WORD: Readonly<Record<string, string>> = { critical: 'Needs action', attention: 'Attention', info: 'For information' };

export function NotificationsPage(props: { api: PlatformApi; userId: string }): ReactElement {
  const { feed, unread, markAllRead, reload } = useNotifications(props.api, props.userId);
  const unreadIds = useMemo(() => new Set(unread.map((i) => i.id)), [unread]);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h1 className="m-0 text-xl font-bold tracking-tight sm:text-2xl">Notifications</h1>
          <span className="max-w-[720px] text-sm leading-relaxed text-muted-foreground">
            What needs a look on the platform, from its own records: new businesses, restricted ones, subscriptions ending,
            failed payments and jobs, locked accounts and account changes. You see the items your role may read. Which ones
            you have read is remembered in this browser only.
          </span>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={unread.length === 0} onClick={markAllRead}>Mark all as read</Button>
      </div>

      {feed.state === 'unknown' ? (
        feed.reason === 'never-read'
          ? <ListSkeleton label="notifications" rows={5} columns={['Notification']} />
          : (
            <div className="rounded-lg border border-dashed border-border p-3.5 text-sm leading-relaxed text-muted-foreground">
              {feed.reason === 'not-permitted' ? 'This role cannot read notifications.' : 'Notifications could not be read just now, so "nothing to report" would be a guess — it is unknown.'}
              <div className="mt-2"><Button type="button" size="sm" variant="outline" onClick={() => { void reload(); }}>Try again</Button></div>
            </div>
          )
      ) : feed.value.length === 0 ? (
        <span className="text-sm text-muted-foreground">Nothing needs attention in the last 30 days.</span>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {feed.value.map((item) => (
            <li key={item.id} className={`rounded-lg border border-border border-l-4 bg-card p-3 ${SEVERITY_TONE[item.severity] ?? ''}`}>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="text-sm font-semibold">{item.title}</span>
                {unreadIds.has(item.id) && <span className="rounded-full bg-primary/15 px-1.5 text-[10px] font-bold uppercase text-primary">New</span>}
                <span className="text-[11px] text-muted-foreground">{SEVERITY_WORD[item.severity] ?? item.severity}</span>
                <time dateTime={item.occurredAt} className="ml-auto font-mono text-xs tabular-nums text-muted-foreground">{item.occurredAt.slice(0, 16).replace('T', ' ')}</time>
              </div>
              <div className="mt-0.5 text-sm text-muted-foreground">{item.detail}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
