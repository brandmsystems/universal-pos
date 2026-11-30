import { useCallback, useEffect, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { PlatformApiError, type PlatformApi } from '../../../services/platformApi.js';
import { known, unknown, type Remote } from '../../../lib/remote.js';
import { WidgetCard } from '../../../components/common/widgets.js';
import { LinesSkeleton } from '@/components/ui/skeleton.js';
import { Button } from '@/components/ui/button.js';

/**
 * Platform settings: the policies the platform runs under, shown, not edited.
 *
 * Every block is read from the server on its own (the security policy from the code that enforces it, the
 * ladder days and countries from their settings, the health from its probes), so one failed read leaves the
 * others standing and is drawn as unknown, never as an empty setting. Nothing on this page changes a setting:
 * a value that is enforced in code is not a form field, and the countries are changed on the Countries screen.
 */

export interface Overview {
  readonly security: {
    readonly accessTokenMinutes: number; readonly refreshTokenHours: number; readonly passwordMinLength: number; readonly passwordHash: string;
    readonly lockout: { readonly freeAttempts: number; readonly examples: readonly { attempt: number; seconds: number }[]; readonly maxSeconds: number };
    readonly impersonationMaxMinutes: number; readonly sessionsEndAtNextRequest: boolean;
  };
  readonly suspensionLadder: { readonly softLockDays: number; readonly hardLockDays: number; readonly retentionDays: number; readonly purgeDays: number };
  readonly notifications: { readonly windowDays: number; readonly sources: readonly string[] };
  readonly notAvailable: readonly { readonly name: string; readonly reason: string }[];
}
interface Countries {
  readonly countries: readonly { code: string; name: string; currency: string; offered: boolean; billable: boolean }[];
  readonly defaultCountry: string; readonly currencies: readonly string[]; readonly salesMayChangeCountry: boolean;
}
interface Category { readonly key: string; readonly label: string; readonly status: string; readonly selectable: boolean }
interface Health { readonly state: string; readonly checkedAt: string; readonly checks: readonly { name: string; state: string; detail: string }[] }
interface Jobs { readonly overdue: readonly string[]; readonly failing: readonly string[]; readonly jobs: readonly unknown[] }

const duration = (seconds: number): string => (seconds >= 60 ? `${Math.round(seconds / 60)} min` : `${seconds} s`);
const HEALTH_TONE: Readonly<Record<string, string>> = { ok: '', degraded: 'text-status-warn', failed: 'text-destructive', unknown: 'text-muted-foreground', not_probed: 'text-muted-foreground' };

/** Reads one thing; a wrong shape or a failure is unknown, and a 403 says the role may not read it. */
function useRead<T>(api: PlatformApi, path: string, valid: (value: unknown) => value is T): { state: Remote<T>; retry: () => void } {
  const [state, setState] = useState<Remote<T>>(unknown<T>());
  const load = useCallback(() => {
    api.get<T>(path)
      .then((value) => setState(valid(value) ? known(value) : unknown<T>('read-failed')))
      .catch((error: unknown) => setState(unknown<T>(error instanceof PlatformApiError && error.failure.kind === 'refused' && error.failure.status === 403 ? 'not-permitted' : 'read-failed')));
  }, [api, path, valid]);
  useEffect(() => { load(); }, [load]);
  return { state, retry: load };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isOverview = (v: unknown): v is Overview => isObject(v) && isObject(v['security']) && isObject(v['suspensionLadder']) && Array.isArray(v['notAvailable']);
const isCountries = (v: unknown): v is Countries => isObject(v) && Array.isArray(v['countries']) && Array.isArray(v['currencies']);
const isCategories = (v: unknown): v is readonly Category[] => Array.isArray(v);
const isHealth = (v: unknown): v is Health => isObject(v) && Array.isArray(v['checks']) && typeof v['state'] === 'string';
const isJobs = (v: unknown): v is Jobs => isObject(v) && Array.isArray(v['overdue']) && Array.isArray(v['failing']);

function Block<T>(props: { title: string; hint?: string; read: { state: Remote<T>; retry: () => void }; children: (value: T) => ReactNode }): ReactElement {
  const s = props.read.state;
  return (
    <WidgetCard title={props.title} {...(props.hint === undefined ? {} : { hint: props.hint })}>
      {s.state === 'unknown'
        ? s.reason === 'never-read'
          ? <LinesSkeleton label={props.title} lines={3} />
          : (
            <div className="text-sm text-muted-foreground">
              {s.reason === 'not-permitted' ? 'This role cannot read this.' : 'Could not be read just now, so this is unknown — not empty.'}
              {s.reason !== 'not-permitted' && <div className="mt-2"><Button type="button" size="sm" variant="outline" onClick={props.read.retry}>Try again</Button></div>}
            </div>
          )
        : props.children(s.value)}
    </WidgetCard>
  );
}

const Row = (props: { label: string; children: ReactNode }): ReactElement => (
  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-1.5 text-sm">
    <dt className="text-muted-foreground">{props.label}</dt>
    <dd className="m-0 text-right font-medium">{props.children}</dd>
  </div>
);

export function PlatformSettings(props: { api: PlatformApi }): ReactElement {
  const overview = useRead(props.api, '/settings/overview', isOverview);
  const countries = useRead(props.api, '/countries', isCountries);
  const categories = useRead(props.api, '/business-categories', isCategories);
  const health = useRead(props.api, '/system/health', isHealth);
  const jobs = useRead(props.api, '/system/jobs', isJobs);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-xl font-bold tracking-tight sm:text-2xl">Platform settings</h1>
        <span className="max-w-[720px] text-sm leading-relaxed text-muted-foreground">
          The policies the platform runs under. These are shown, not edited here: a value enforced in the platform&rsquo;s code
          is not a form field, and no setting on this page can weaken a security control or reach a business&rsquo;s data.
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Block title="Account security" hint="Enforced for every platform account." read={overview}>
          {(o) => (
            <dl className="m-0 divide-y divide-border">
              <Row label="Passwords">{o.security.passwordHash}, at least {o.security.passwordMinLength} characters</Row>
              <Row label="Access token lasts">{o.security.accessTokenMinutes} minutes</Row>
              <Row label="Sign-in lasts (refresh)">{o.security.refreshTokenHours} hours</Row>
              <Row label="Lock after failed sign-ins">after {o.security.lockout.freeAttempts} refusals: {o.security.lockout.examples.slice(0, 3).map((e) => duration(e.seconds)).join(', ')}… up to {duration(o.security.lockout.maxSeconds)}</Row>
              <Row label="Ending a person&rsquo;s sessions">{o.security.sessionsEndAtNextRequest ? 'takes effect at their next request' : 'at the end of the token'}</Row>
              <Row label="Impersonation of a business">at most {o.security.impersonationMaxMinutes} minutes, with a reason</Row>
            </dl>
          )}
        </Block>

        <Block title="Suspension ladder" hint="Days after a business first falls behind on payment. Changed in the platform's database settings, never by a job that bills." read={overview}>
          {(o) => (
            <dl className="m-0 divide-y divide-border">
              <Row label="Read-only (soft lock)">day {o.suspensionLadder.softLockDays}</Row>
              <Row label="Sign-in blocked (hard lock)">day {o.suspensionLadder.hardLockDays}</Row>
              <Row label="Retention">day {o.suspensionLadder.retentionDays}</Row>
              <Row label="Anonymised (purge)">day {o.suspensionLadder.purgeDays}</Row>
            </dl>
          )}
        </Block>

        <Block title="Countries and currencies" hint="What a new business can be set up in. Changed on the Countries screen." read={countries}>
          {(c) => (
            <dl className="m-0 divide-y divide-border">
              <Row label="Default country">{c.countries.find((x) => x.code === c.defaultCountry)?.name ?? c.defaultCountry}</Row>
              <Row label="Offered">{c.countries.filter((x) => x.offered).map((x) => x.name).join(', ') || 'none'}</Row>
              <Row label="Currencies">{c.currencies.join(', ') || 'none'}</Row>
              <Row label="Sales may change a business&rsquo;s country">{c.salesMayChangeCountry ? 'yes' : 'no'}</Row>
            </dl>
          )}
        </Block>

        <Block title="Supported business types" hint="From the product's registry. A type is available when its workflow is built and it is switched on." read={categories}>
          {(rows) => (
            <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
              {rows.map((r) => (
                <li key={r.key} className="flex justify-between gap-3 py-1.5 text-sm">
                  <span>{r.label}</span>
                  <span className={r.selectable ? 'font-medium' : 'text-muted-foreground'}>{r.status === 'planned' ? 'Planned' : r.selectable ? (r.status === 'preview' ? 'Preview, on' : 'Available, on') : 'Switched off'}</span>
                </li>
              ))}
            </ul>
          )}
        </Block>

        <Block title="System health" hint="Probes the platform runs on itself; one it cannot run is reported as not probed." read={health}>
          {(h) => (
            <div className="flex flex-col gap-2">
              <div className={`text-sm font-semibold ${HEALTH_TONE[h.state] ?? ''}`}>Overall: {h.state.replace(/_/g, ' ')}</div>
              <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
                {h.checks.map((c) => (
                  <li key={c.name} className="py-1.5 text-sm">
                    <span className={`font-medium ${HEALTH_TONE[c.state] ?? ''}`}>{c.name}</span>
                    <span className="ml-2 text-xs text-muted-foreground">{c.state.replace(/_/g, ' ')}</span>
                    <div className="text-xs text-muted-foreground">{c.detail}</div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Block>

        <Block title="Background jobs" read={jobs}>
          {(j) => (
            <div className="flex flex-col gap-1 text-sm">
              <span>{j.overdue.length === 0 ? 'No job is overdue.' : `Overdue: ${j.overdue.join(', ')}`}</span>
              <span>{j.failing.length === 0 ? 'No job is failing.' : `Failing: ${j.failing.join(', ')}`}</span>
              <span className="text-xs text-muted-foreground">{j.jobs.length} job(s) are scheduled.</span>
            </div>
          )}
        </Block>
      </div>

      <Block title="Notifications" hint="Shown in the console only. What each role sees follows the keys it holds." read={overview}>
        {(o) => (
          <div className="flex flex-col gap-1 text-sm">
            <span>Items from the last {o.notifications.windowDays} days, from the platform&rsquo;s own records:</span>
            <ul className="m-0 list-disc pl-5 text-muted-foreground">{o.notifications.sources.map((s) => <li key={s}>{s}</li>)}</ul>
          </div>
        )}
      </Block>

      <Block title="Not available" hint="Listed so a missing control is read as not built, not forgotten." read={overview}>
        {(o) => (
          <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
            {o.notAvailable.map((n) => (
              <li key={n.name} className="py-2 text-sm"><span className="font-semibold">{n.name}</span><div className="text-xs text-muted-foreground">{n.reason}</div></li>
            ))}
          </ul>
        )}
      </Block>
    </div>
  );
}
