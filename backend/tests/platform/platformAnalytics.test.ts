import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  AnalyticsFilterInvalidError, MAX_RANGE_MONTHS, checkedFilters, checkedRange, monthsBetween, TENANT_STATUSES,
} from '../../src/modules/platform/analytics.js';
import { decodeCursor, encodeCursor, likeContains, AuditFilterInvalidError } from '../../src/modules/platform/auditLog.js';

/**
 * The pure parts of the Super Admin's analytics and audit modules, and the rule that keeps both
 * on the control plane. The queries are exercised against the database in
 * `tests/http/platformSurface.test.ts` and `tests/http/moduleGates.test.ts`.
 */

const SRC = path.resolve(import.meta.dirname, '../../src/modules/platform');

describe('the control plane reads no tenant data', () => {
  for (const file of ['analytics.ts', 'auditLog.ts', 'businessCategories.ts', 'subscriptionsView.ts', 'notificationFeed.ts']) {
    it(`${file} names no app.* table and imports nothing from the tenant plane`, () => {
      const source = readFileSync(path.join(SRC, file), 'utf8');
      expect(source.length, 'the file was read').toBeGreaterThan(1500);
      // SQL text: `app.` followed by a table, outside comments.
      const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(code.match(/\bapp\.[a-z_]+/g) ?? [], 'a tenant-plane table').toEqual([]);
      expect(code.match(/from\s+'(\.\.\/)+modules\/(orders|payments|businesses|inventory|users)\//g) ?? []).toEqual([]);
    });
  }

  it('is not vacuous: the scan catches a synthetic tenant-table read', () => {
    const synthetic = "SELECT count(*) FROM app.table_session";
    expect(synthetic.match(/\bapp\.[a-z_]+/g)).toEqual(['app.table_session']);
  });
});

describe('analytics ranges', () => {
  const now = new Date('2026-11-30T10:00:00Z');

  it('defaults to the last 12 months ending this month, first to last', () => {
    const { from, to } = checkedRange({}, now);
    const months = monthsBetween(from, to);
    expect(months).toHaveLength(12);
    expect(months[0]).toBe('2025-12');
    expect(months.at(-1)).toBe('2026-11');
  });

  it('counts a range across a year boundary and a single month', () => {
    expect(monthsBetween(new Date('2025-11-15T00:00:00Z'), new Date('2026-02-01T00:00:00Z'))).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
    expect(monthsBetween(new Date('2026-05-03T00:00:00Z'), new Date('2026-05-28T00:00:00Z'))).toEqual(['2026-05']);
  });

  it('refuses a backwards range, a garbage date and more than 36 months', () => {
    expect(() => checkedRange({ from: '2026-12-01', to: '2026-01-01' }, now)).toThrow(AnalyticsFilterInvalidError);
    expect(() => checkedRange({ from: 'x' }, now)).toThrow(/from must be a date/);
    expect(() => checkedRange({ from: '2020-01-01', to: '2026-01-01' }, now)).toThrow(/at most 36 months/);
    expect(MAX_RANGE_MONTHS).toBe(36);
    expect(() => checkedRange({ from: '2023-12-01', to: '2026-11-30' }, now)).not.toThrow();
  });
});

describe('analytics filters', () => {
  it('accepts a registry business type, a known status and a plan key; absent means no filter', () => {
    expect(checkedFilters({})).toEqual({ businessType: null, status: null, planKey: null });
    expect(checkedFilters({ businessType: 'general_retail', status: 'active', planKey: 'basic' }))
      .toEqual({ businessType: 'general_retail', status: 'active', planKey: 'basic' });
  });

  it('refuses a name the registry, the ladder or the plan keys do not have (including inherited object keys)', () => {
    for (const bad of [{ businessType: 'spaceship' }, { businessType: 'constructor' }, { businessType: '__proto__' },
      { status: 'exploded' }, { planKey: 'Not A Key' }, { planKey: '1x' }]) {
      expect(() => checkedFilters(bad), JSON.stringify(bad)).toThrow(AnalyticsFilterInvalidError);
    }
  });

  it('the status list is the ladder the database allows (a floor, so an empty list cannot pass)', () => {
    expect(TENANT_STATUSES.length).toBeGreaterThanOrEqual(8);
    expect(TENANT_STATUSES).toEqual(expect.arrayContaining(['active', 'past_due', 'soft_lock', 'hard_lock', 'deactivated', 'purged']));
  });
});

describe('audit paging and search helpers', () => {
  it('a cursor round-trips, and one this endpoint did not issue is refused', () => {
    const at = new Date('2026-11-30T10:11:12.345Z');
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const decoded = decodeCursor(encodeCursor(at, id));
    expect(decoded.id).toBe(id);
    expect(decoded.occurredAt.toISOString()).toBe(at.toISOString());
    for (const bad of ['garbage', '', Buffer.from('nope').toString('base64url'),
      Buffer.from(`${at.toISOString()}|not-a-uuid`).toString('base64url'),
      Buffer.from(`not-a-date|${id}`).toString('base64url'),
      Buffer.from(`${at.toISOString()}|${id}|extra`).toString('base64url')]) {
      expect(() => decodeCursor(bad), bad).toThrow(AuditFilterInvalidError);
    }
  });

  it('a typed search escapes LIKE wildcards so % and _ match themselves', () => {
    expect(likeContains('ann')).toBe('%ann%');
    expect(likeContains('50%_off\\')).toBe('%50\\%\\_off\\\\%');
  });
});
