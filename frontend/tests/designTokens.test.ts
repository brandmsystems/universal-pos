import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { a } from '../src/app/admin/tokens.js';
import { status } from '../src/app/admin/viz.js';

/**
 * Design-token consistency. The three shells (admin, platform, POS) keep their OWN Tailwind `@theme`
 * stylesheets on purpose, with different values for the same names; nothing here merges them or
 * changes a value. These tests only make three things impossible to break quietly:
 *
 *  1. the names every shell must define (shadcn's components read them in all three);
 *  2. which names differ between shells (a rename or an addition must be a visible edit below);
 *  3. the admin stylesheet's colours equal `app/admin/tokens.ts` and `viz.ts`, which `admin.css`
 *     calls "a deliberate copy" and until now only promised in a comment.
 * Plus: each shell's identity (primary colour, radius) is pinned, so an accidental merge fails.
 */

const STYLES = path.resolve(import.meta.dirname, '../src/styles');

/** The declarations inside a stylesheet's `@theme { ... }` block, comments removed. */
export function themeTokens(css: string): Map<string, string> {
  const start = css.search(/@theme\s*\{/);
  if (start < 0) return new Map();
  let depth = 0;
  let end = start;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}') { depth -= 1; if (depth === 0) { end = i; break; } }
  }
  const body = css.slice(css.indexOf('{', start) + 1, end).replace(/\/\*[\s\S]*?\*\//g, '');
  return new Map([...body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()] as const));
}

const read = (name: string): Map<string, string> => themeTokens(readFileSync(path.join(STYLES, `${name}.css`), 'utf8'));
const admin = read('admin');
const platform = read('platform');
const pos = read('pos');

/** What every shell defines: the shadcn semantic colours the shared `components/ui` read, fonts and the radius scale. */
const REQUIRED = [
  '--color-background', '--color-foreground', '--color-card', '--color-card-foreground', '--color-border',
  '--color-input', '--color-muted-foreground', '--color-primary', '--color-primary-foreground', '--color-ring',
  '--color-destructive', '--color-destructive-foreground', '--font-ui', '--font-mono',
  '--radius', '--radius-sm', '--radius-md', '--radius-lg', '--radius-xl',
] as const;

/** Names only ONE of admin/platform defines, today. A new divergence must be added here on purpose. */
const KNOWN_DIVERGENCE = {
  adminOnly: ['--color-ink-orange', '--color-status-serious', '--color-status-warning'],
  platformOnly: ['--color-chart-1', '--color-status-warn'],
} as const;

describe('the three @theme blocks are read', () => {
  it('finds a real number of tokens in each (a floor, so an unreadable stylesheet cannot pass)', () => {
    expect(admin.size).toBeGreaterThanOrEqual(30);
    expect(platform.size).toBeGreaterThanOrEqual(29);
    expect(pos.size).toBeGreaterThanOrEqual(20);
    expect(admin.get('--color-primary')).toBeDefined();
  });

  it('is not vacuous: the parser reads a synthetic block and ignores comments and later blocks', () => {
    const synthetic = '@theme { /* --x: 1; */ --a: 1px; --b: #fff; } .x { --c: 2; }';
    expect([...themeTokens(synthetic)]).toEqual([['--a', '1px'], ['--b', '#fff']]);
    expect(themeTokens('body { color: red }').size).toBe(0);
  });
});

describe('every shell defines the names the shared components read', () => {
  it.each([['admin', admin], ['platform', platform], ['pos', pos]] as const)('%s', (_name, tokens) => {
    expect(REQUIRED.filter((token) => !tokens.has(token)), 'missing token names').toEqual([]);
  });
});

describe('the names that differ between admin and platform are the known ones', () => {
  it('lists exactly the divergences recorded above (a rename or an addition fails until it is recorded)', () => {
    const only = (x: Map<string, string>, y: Map<string, string>): string[] => [...x.keys()].filter((k) => !y.has(k)).sort();
    expect(only(admin, platform)).toEqual([...KNOWN_DIVERGENCE.adminOnly]);
    expect(only(platform, admin)).toEqual([...KNOWN_DIVERGENCE.platformOnly]);
  });

  it('records the one naming mismatch worth fixing someday: the amber status is `warning` in admin and `warn` in platform', () => {
    // Not changed here (renaming a class changes call sites in two shells); this pins that it is known.
    expect(admin.has('--color-status-warning')).toBe(true);
    expect(platform.has('--color-status-warn')).toBe(true);
  });
});

describe('each shell keeps its own look (an accidental merge or value edit fails)', () => {
  it.each([
    ['admin', admin, { '--color-primary': '#FA5C00', '--color-background': '#F7F7F7', '--radius': '4px' }],
    ['platform', platform, { '--color-primary': '#199e70', '--color-background': '#0A0A0F', '--radius': '10px' }],
    ['pos', pos, { '--radius': '10px', '--color-background': '#F7F7F7' }],
  ] as const)('%s', (_name, tokens, expected) => {
    for (const [token, value] of Object.entries(expected)) {
      expect(tokens.get(token)?.toLowerCase(), token).toBe(value.toLowerCase());
    }
  });
});

describe('admin.css colours equal tokens.ts and viz.ts (the copy it says it keeps)', () => {
  const lower = (v: string | undefined): string | undefined => v?.toLowerCase();
  const gradientEnd = /#[0-9a-f]{6}(?=\))/i.exec(a.brandGradient)?.[0];

  it('maps each CSS token to its source value', () => {
    const pairs: ReadonlyArray<readonly [string, string | undefined]> = [
      ['--color-background', a.surface], ['--color-muted', a.surface], ['--color-card', a.card], ['--color-popover', a.card],
      ['--color-secondary', a.card], ['--color-border', a.hairline], ['--color-foreground', a.ink],
      ['--color-card-foreground', a.ink], ['--color-primary-foreground', a.inkStrong],
      ['--color-muted-foreground', a.inkMuted], ['--color-destructive', a.stop], ['--color-ink-orange', a.inkOrange],
      ['--color-primary', gradientEnd], ['--color-ring', gradientEnd],
      ['--color-status-good', status.good], ['--color-status-warning', status.warning],
      ['--color-status-serious', status.serious], ['--color-status-critical', status.critical],
      ['--radius', `${a.radius}px`], ['--font-ui', a.fontUi], ['--font-mono', a.fontMono],
    ];
    expect(pairs.length).toBeGreaterThanOrEqual(20);
    expect(gradientEnd, 'the gradient has a second stop').toBeDefined();
    const wrong = pairs.filter(([token, source]) => lower(admin.get(token)) !== lower(source))
      .map(([token, source]) => `${token}: css ${admin.get(token)} vs source ${source}`);
    expect(wrong).toEqual([]);
  });

  it('is not vacuous: a changed value would be reported', () => {
    expect(lower(admin.get('--color-primary'))).not.toBe(lower(a.stop));
  });
});
