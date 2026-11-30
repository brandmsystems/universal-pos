import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { PlatformApiError, type PlatformApi } from '../../../services/platformApi.js';
import { known, stale, unknown, type Remote } from '../../../lib/remote.js';
import { ListSkeleton } from '../../../components/platform/skeletons.js';
import { Button } from '@/components/ui/button.js';
import { Input } from '@/components/ui/input.js';
import { Label } from '@/components/ui/label.js';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table.js';

/**
 * The control plane's audit history, read from `GET /api/platform/audit`.
 *
 * Everything shown is the server's own record: who, in which role, what, on what, when, from which
 * address, and the NAMES of the fields a decision wrote. Values never arrive (the server does not send
 * the before/after images), and nothing is composed here. A row exists only for an action that
 * committed, so the column says "Recorded"; a failed attempt is not in this log by design.
 *
 * "Unknown" is not "empty": a failed read is drawn as unknown, never as "no events".
 */

export interface AuditRow {
  readonly id: string;
  readonly occurredAt: string;
  readonly actorEmail: string;
  readonly actorRole: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string | null;
  readonly tenantId: string | null;
  readonly tenantName: string | null;
  readonly ip: string | null;
  readonly requestId: string;
  readonly changedFields: readonly string[];
}

interface AuditPage { readonly rows: readonly AuditRow[]; readonly next: string | null }

interface Filters { actor: string; action: string; from: string; to: string }
const NO_FILTERS: Filters = { actor: '', action: '', from: '', to: '' };
const PAGE = 50;

/** `from` is the start of the chosen day and `to` is the start of the day AFTER the chosen one, local time. */
export function queryFor(filters: Filters, cursor: string | null): string {
  const q = new URLSearchParams({ limit: String(PAGE) });
  if (filters.actor.trim() !== '') q.set('actor', filters.actor.trim());
  if (filters.action.trim() !== '') q.set('action', filters.action.trim());
  if (filters.from !== '') q.set('from', new Date(`${filters.from}T00:00:00`).toISOString());
  if (filters.to !== '') {
    const end = new Date(`${filters.to}T00:00:00`);
    end.setDate(end.getDate() + 1);
    q.set('to', end.toISOString());
  }
  if (cursor !== null) q.set('cursor', cursor);
  return `/audit?${q.toString()}`;
}

const ROLE_WORDS: Readonly<Record<string, string>> = {
  super_admin: 'Super Admin', sales: 'Sales Person', support: 'Support', billing: 'Billing', read_only: 'Read only',
};

function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

export function AuditLogs(props: { api: PlatformApi }): ReactElement {
  const [rows, setRows] = useState<Remote<readonly AuditRow[]>>(unknown<readonly AuditRow[]>());
  const [next, setNext] = useState<string | null>(null);
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);
  const [applied, setApplied] = useState<Filters>(NO_FILTERS);
  const [more, setMore] = useState<{ busy: boolean; failed: boolean }>({ busy: false, failed: false });
  const [refusal, setRefusal] = useState<string | null>(null);
  // Answers can arrive out of order when the filters change quickly; only the latest request may write.
  const latest = useRef(0);

  const load = useCallback(async (filters: Filters): Promise<void> => {
    const mine = ++latest.current;
    setRefusal(null);
    try {
      const page = await props.api.get<AuditPage>(queryFor(filters, null));
      if (mine !== latest.current) return;
      setRows(known(page.rows)); setNext(page.next);
    } catch (error) {
      if (mine !== latest.current) return;
      if (error instanceof PlatformApiError && error.failure.kind === 'refused' && error.failure.status === 400) {
        setRefusal(error.message);
        return;
      }
      setRows((current) => (error instanceof PlatformApiError && error.failure.kind === 'offline'
        ? stale(current)
        : unknown<readonly AuditRow[]>(error instanceof PlatformApiError && error.failure.kind === 'refused'
          && error.failure.status === 403 ? 'not-permitted' : 'read-failed')));
    }
  }, [props.api]);

  useEffect(() => { void load(applied); }, [load, applied]);

  async function loadMore(): Promise<void> {
    if (next === null || rows.state === 'unknown') return;
    setMore({ busy: true, failed: false });
    const mine = latest.current;
    try {
      const page = await props.api.get<AuditPage>(queryFor(applied, next));
      if (mine !== latest.current) return;
      setRows((current) => (current.state === 'unknown' ? current : known([...current.value, ...page.rows])));
      setNext(page.next);
      setMore({ busy: false, failed: false });
    } catch {
      setMore({ busy: false, failed: true });
    }
  }

  function apply(event: FormEvent): void {
    event.preventDefault();
    setRows(unknown<readonly AuditRow[]>());
    setNext(null);
    setApplied(draft);
  }

  function clear(): void {
    setDraft(NO_FILTERS);
    setRows(unknown<readonly AuditRow[]>());
    setNext(null);
    setApplied(NO_FILTERS);
  }

  const filtersActive = JSON.stringify(applied) !== JSON.stringify(NO_FILTERS);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-xl font-bold tracking-tight sm:text-2xl">Audit logs</h1>
        <span className="max-w-[680px] text-sm leading-relaxed text-muted-foreground">
          Every decision made on the control plane, newest first. Each row was written by the server in the same
          step as the change, so a decision that did not happen is not here. Field names are shown; values never are.
        </span>
      </div>

      <form onSubmit={apply} className="grid gap-3 rounded-lg border border-border bg-card p-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="flex flex-col gap-1">
          <Label htmlFor="audit-actor" className="text-xs">Who (email)</Label>
          <Input id="audit-actor" value={draft.actor} onChange={(e) => setDraft({ ...draft, actor: e.target.value })} placeholder="part of an email" />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="audit-action" className="text-xs">Action</Label>
          <Input id="audit-action" value={draft.action} onChange={(e) => setDraft({ ...draft, action: e.target.value })} placeholder="e.g. tenant.edited" />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="audit-from" className="text-xs">From</Label>
          <Input id="audit-from" type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="audit-to" className="text-xs">To</Label>
          <Input id="audit-to" type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
        </div>
        <div className="flex items-end gap-2">
          <Button type="submit" size="sm">Apply</Button>
          {(filtersActive || JSON.stringify(draft) !== JSON.stringify(NO_FILTERS)) && (
            <Button type="button" size="sm" variant="outline" onClick={clear}>Clear</Button>
          )}
        </div>
      </form>

      {refusal !== null && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-card p-3 text-sm text-destructive">{refusal}</div>
      )}

      {rows.state === 'unknown' ? (
        rows.reason === 'never-read'
          ? <ListSkeleton label="audit log" rows={6} columns={['When', 'Who', 'Action', 'On', 'Fields', 'From']} />
          : (
            <div className="rounded-lg border border-dashed border-border p-3.5 text-sm leading-relaxed text-muted-foreground">
              {rows.reason === 'not-permitted'
                ? 'This role cannot read the audit log.'
                : 'The audit log could not be read just now, so this list is not "empty" — it is unknown.'}
              <div className="mt-2"><Button type="button" size="sm" variant="outline" onClick={() => { void load(applied); }}>Try again</Button></div>
            </div>
          )
      ) : rows.value.length === 0 ? (
        <span className="text-sm text-muted-foreground">
          {filtersActive ? 'No events match these filters.' : 'No events have been recorded yet.'}
        </span>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>When</TableHead>
                  <TableHead>Who</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>On</TableHead>
                  <TableHead>Fields written</TableHead>
                  <TableHead>From</TableHead>
                  <TableHead>Result</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.value.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap font-mono text-xs">{when(row.occurredAt)}</TableCell>
                    <TableCell>
                      <div className="text-sm font-semibold">{row.actorEmail}</div>
                      <div className="text-xs text-muted-foreground">{ROLE_WORDS[row.actorRole] ?? row.actorRole}</div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{row.action}</TableCell>
                    <TableCell>
                      <div className="text-sm">{row.tenantName ?? '—'}</div>
                      <div className="font-mono text-[11px] text-muted-foreground">{row.targetType}</div>
                    </TableCell>
                    <TableCell className="max-w-[240px] text-xs text-muted-foreground">
                      {row.changedFields.length === 0 ? '—' : row.changedFields.join(', ')}
                    </TableCell>
                    <TableCell className="font-mono text-xs" title={row.requestId}>{row.ip ?? '—'}</TableCell>
                    <TableCell className="text-xs">Recorded</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted-foreground">{rows.value.length} shown{next === null ? ' — that is every event for this filter' : ''}</span>
            {next !== null && (
              <Button type="button" size="sm" variant="outline" disabled={more.busy} onClick={() => { void loadMore(); }}>
                {more.busy ? 'Loading…' : 'Load more'}
              </Button>
            )}
            {more.failed && <span role="alert" className="text-xs text-destructive">Could not load more. Try again.</span>}
          </div>
        </>
      )}
    </div>
  );
}
