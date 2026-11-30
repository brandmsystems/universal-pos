import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * WHICH DOCUMENT nginx SERVES FOR WHICH ADDRESS, as the config is TODAY.
 *
 * nginx takes the longest matching prefix, stops if that prefix is `^~`, and otherwise
 * takes the FIRST matching regex in file order. Order is therefore behaviour, and any
 * change to the routes (the planned `/{slug}/admin/...` and `/platform` addresses) must
 * edit this table on purpose. Nothing here changes a route: it records what exists,
 * including the two gaps that a route change has to close first (marked GAP). See
 * `universal.pos.md` sections 5.1 and 5.2.
 */

const WEB = path.resolve(import.meta.dirname, '..');
const conf = readFileSync(path.resolve(WEB, '../deploy/web.nginx.conf'), 'utf8');

interface Location { readonly kind: string; readonly pattern: string; readonly body: string }
const locations: readonly Location[] = [...conf.matchAll(/location\s+(\^~\s+|~\s+)?(?:"([^"]+)"|(\S+))\s*\{([^}]*)/g)]
  .map((m) => ({ kind: (m[1] ?? '').trim(), pattern: (m[2] ?? m[3])!, body: m[4]! }));

function route(uri: string): Location {
  const prefix = locations.filter((l) => l.kind !== '~' && uri.startsWith(l.pattern))
    .sort((a, b) => b.pattern.length - a.pattern.length)[0];
  if (prefix?.kind === '^~') return prefix;
  return locations.find((l) => l.kind === '~' && new RegExp(l.pattern).test(uri)) ?? prefix!;
}

/** What the visitor receives: the document of the last `try_files` argument, a file by its own name, or the API. */
function serves(uri: string): string {
  const where = route(uri);
  if (where.pattern === '/api/') return 'api';
  if (where.pattern === '/assets/') return 'asset';
  const tried = /try_files\s+([^;]+);/.exec(where.body)?.[1]?.trim().split(/\s+/) ?? [];
  // The document is the last file argument; a trailing `=404` is only the fallback status.
  const last = tried.filter((a) => a.startsWith('/')).pop()!;
  // `try_files $uri ... /x.html`: a file that exists is served as itself first (only addresses with a dot).
  if (tried[0] === '$uri' && /\.[a-z0-9]+$/.test(uri)) return `file:${uri}`;
  return last;
}

describe('the nginx config is read, and its rule order is what the routes rely on', () => {
  const regexes = locations.filter((l) => l.kind === '~').map((l) => l.pattern);
  const at = (needle: string): number => regexes.findIndex((p) => p.includes(needle));

  it('finds the locations it expects (a floor, so an unreadable config cannot pass)', () => {
    expect(locations.length).toBeGreaterThanOrEqual(7);
    expect(regexes.length).toBeGreaterThanOrEqual(4);
    expect(locations.map((l) => l.pattern)).toEqual(expect.arrayContaining(['/', '/assets/', '/api/']));
  });

  it('puts /superadmin before the slug-shaped rules, the POS pages before the admin sections, and the API above every regex', () => {
    const superadmin = at('^/superadmin');
    const slugOnly = regexes.findIndex((p) => p.startsWith('^/[a-z0-9][a-z0-9-]{1,62}/?$'));
    const pos = at('(pos|kot|billing)');
    const section = regexes.findIndex((p) => p.endsWith('/[a-z][a-z-]*/?$') && !p.includes('pos'));
    expect([superadmin, slugOnly, pos, section].every((i) => i >= 0), 'all four rules exist').toBe(true);
    expect(superadmin, '/superadmin before the slug rule').toBeLessThan(slugOnly);
    expect(pos, 'POS pages before the admin sections').toBeLessThan(section);
    // `/api/` is a `^~` prefix, which stops the regex search, so no slug-shaped regex can shadow it.
    expect(locations.find((l) => l.pattern === '/api/')?.kind).toBe('^~');
  });
});

describe('what each address serves today', () => {
  const TODAY: ReadonlyArray<readonly [string, string, string]> = [
    // [address, document, note]
    ['/spicegarden', '/admin.html', 'a business\'s own address: the Business Admin document'],
    ['/spicegarden/', '/admin.html', ''],
    ['/spicegarden/menu', '/admin.html', 'an admin section'],
    ['/spicegarden/tablets', '/admin.html', 'an admin section'],
    ['/spicegarden/pos', '/index.html', 'the POS'],
    ['/spicegarden/kot', '/index.html', 'older POS alias (bookmarked tills)'],
    ['/spicegarden/billing', '/index.html', 'older POS alias (bookmarked tills)'],
    ['/superadmin', '/platform.html', 'Super Admin console'],
    ['/superadmin/plans', '/platform.html', ''],
    ['/api/healthz', 'api', 'proxied'],
    ['/api/public/restaurants/spicegarden/manifest', 'api', 'the installed POS app\'s manifest'],
    ['/assets/app-abc123.js', 'asset', 'content-hashed, cached for good'],
    ['/admin.html', 'file:/admin.html', 'owner setup links are /admin.html#invite=...'],
    ['/platform.html', 'file:/platform.html', 'today\'s entry for every platform role except Super Admin'],
    ['/pos-sw.js', 'file:/pos-sw.js', 'the POS service worker'],
  ];

  it.each(TODAY)('%s -> %s', (address, document) => {
    expect(serves(address)).toBe(document);
  });

  it('GAP 1: a three-segment admin address (/{slug}/admin/menu) falls through to the POS document', () => {
    // Recorded, not endorsed. A route change must add a rule for it BEFORE any link points there,
    // or a manager's admin link opens the till.
    expect(serves('/spicegarden/admin/menu')).toBe('/index.html');
    expect(serves('/spicegarden/admin/settings/tax')).toBe('/index.html');
  });

  it('GAP 2: /platform is read as a business slug and serves the Business Admin document', () => {
    expect(serves('/platform')).toBe('/admin.html');
    expect(serves('/platform/dashboard')).toBe('/admin.html');
    // `platform` is a reserved slug (shared/src/constants/slug.ts), so no business can claim it;
    // the gap is only that the console has no rule here yet.
  });

  it('the two-segment /{slug}/admin is today an unknown admin section (the dashboard shows)', () => {
    expect(serves('/spicegarden/admin')).toBe('/admin.html');
  });

  it('the table is not vacuous: the router distinguishes the five documents', () => {
    const documents = new Set(TODAY.map(([address]) => serves(address)));
    expect([...documents].sort()).toEqual(['/admin.html', '/index.html', '/platform.html', 'api', 'asset', 'file:/admin.html', 'file:/platform.html', 'file:/pos-sw.js'].sort());
  });
});
