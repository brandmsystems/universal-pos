import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PlatformSettings, type Overview } from '../src/features/settings/platform/PlatformSettings.js';
import { PlatformApiError, type PlatformApi } from '../src/services/platformApi.js';

/**
 * The Platform settings page: it shows what the server says, each block on its own read, and offers nothing
 * that changes a setting. A failed block is unknown, not empty, and does not take the others down.
 */

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); });

const overview: Overview = {
  security: {
    accessTokenMinutes: 15, refreshTokenHours: 12, passwordMinLength: 12, passwordHash: 'argon2id',
    lockout: { freeAttempts: 2, examples: [{ attempt: 3, seconds: 60 }, { attempt: 4, seconds: 120 }, { attempt: 5, seconds: 240 }], maxSeconds: 900 },
    impersonationMaxMinutes: 60, sessionsEndAtNextRequest: true,
  },
  suspensionLadder: { softLockDays: 7, hardLockDays: 15, retentionDays: 45, purgeDays: 135 },
  notifications: { windowDays: 30, sources: ['New and restricted businesses', 'Failed payments and overdue invoices'] },
  notAvailable: [{ name: 'Multi-factor authentication', reason: 'Not built. Planned with the security phase.' }],
};
const countries = {
  countries: [{ code: 'IN', name: 'India', currency: 'INR', offered: true, billable: true }, { code: 'AE', name: 'United Arab Emirates', currency: 'AED', offered: false, billable: false }],
  defaultCountry: 'IN', currencies: ['INR'], salesMayChangeCountry: false,
};
const categories = [
  { key: 'restaurant', label: 'Restaurant / Hotel', status: 'available', selectable: true },
  { key: 'general_retail', label: 'General retail', status: 'preview', selectable: false },
  { key: 'optical', label: 'Optical shop', status: 'planned', selectable: false },
];
const health = { state: 'degraded', checkedAt: 'x', checks: [{ name: 'audit partitions', state: 'ok', detail: 'next three months exist' }, { name: 'outbox', state: 'degraded', detail: '2 messages are late' }] };
const jobs = { jobs: [{}, {}, {}], overdue: ['billing.ladder'], failing: [] };

function fakeApi(over: Record<string, () => unknown> = {}): { api: PlatformApi; paths: string[] } {
  const paths: string[] = [];
  const answers: Record<string, () => unknown> = {
    '/settings/overview': () => overview, '/countries': () => countries, '/business-categories': () => categories,
    '/system/health': () => health, '/system/jobs': () => jobs, ...over,
  };
  return { paths, api: { get: async (path: string) => { paths.push(path); return answers[path]!(); } } as unknown as PlatformApi };
}
const tick = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function mount(api: PlatformApi): Promise<void> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<PlatformSettings api={api} />); });
  await tick();
}

describe('the Platform settings page', () => {
  it('reads each block on its own and draws the values the server gave', async () => {
    const { api, paths } = fakeApi();
    await mount(api);
    // Five independent reads, the overview once (the blocks that share it are drawn from the one answer).
    expect([...paths].sort()).toEqual(['/business-categories', '/countries', '/settings/overview', '/system/health', '/system/jobs']);
    const text = host.textContent ?? '';
    for (const expected of ['argon2id, at least 12 characters', '15 minutes', '12 hours', 'after 2 refusals: 1 min, 2 min, 4 min… up to 15 min', 'takes effect at their next request',
      'at most 60 minutes', 'day 7', 'day 15', 'day 45', 'day 135', 'India', 'INR', 'Restaurant / Hotel', 'Available, on', 'Switched off', 'Planned',
      'Overall: degraded', 'audit partitions', '2 messages are late', 'Overdue: billing.ladder', 'No job is failing.', '3 job(s) are scheduled.',
      'Items from the last 30 days', 'Multi-factor authentication', 'Not built. Planned with the security phase.']) {
      expect(text, expected).toContain(expected);
    }
  });

  it('offers nothing that changes a setting: no input, no select, no save', async () => {
    await mount(fakeApi().api);
    expect(host.querySelectorAll('input, select, textarea')).toHaveLength(0);
    expect([...host.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual([]);
    expect(host.textContent).toContain('shown, not edited here');
  });

  it('a block that cannot be read is unknown with a retry, and the others still draw', async () => {
    const { api } = fakeApi({ '/system/health': () => { throw new PlatformApiError({ kind: 'unreachable' } as never, 'down'); } });
    await mount(api);
    expect(host.textContent).toContain('Could not be read just now, so this is unknown — not empty.');
    expect(host.textContent).toContain('argon2id');
    expect(host.textContent).toContain('India');
    expect([...host.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['Try again']);
    expect(host.textContent).not.toContain('Overall:');
  });

  it('says plainly when the role may not read a block', async () => {
    const { api } = fakeApi({ '/system/jobs': () => { throw new PlatformApiError({ kind: 'refused', status: 403 } as never, 'no'); } });
    await mount(api);
    expect(host.textContent).toContain('This role cannot read this.');
    expect(host.textContent).toContain('Overall: degraded');
  });

  it('an answer of the wrong shape is unknown, never drawn as an empty setting', async () => {
    await mount(fakeApi({ '/countries': () => ({ nope: true }), '/business-categories': () => 'nope' }).api);
    expect((host.textContent ?? '').match(/so this is unknown — not empty/g)?.length).toBe(2);
    expect(host.textContent).not.toContain('Offered');
  });
});
