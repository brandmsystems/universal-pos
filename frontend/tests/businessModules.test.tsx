import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createStore } from '../src/services/storage.js';
import { createApi } from '../src/services/api.js';
import { SetupStep } from '../src/features/settings/admin/setup/Setup.js';
import type { KitchensStepProps } from '../src/features/settings/admin/setup/common.js';

/**
 * The rule of `src/business-modules/README.md`, held by tests:
 *  1. Shared code never imports a business type's folder; the shell hands a type's piece in as a prop.
 *  2. A type never imports another type's folder (no second type exists yet; the scan is ready for it).
 *  3. The Kitchens step reaches the screen only through the shell's slot.
 */

const SRC = path.resolve(import.meta.dirname, '../src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}
const rel = (file: string): string => path.relative(SRC, file).split(path.sep).join('/');

/** `from '...business-modules/<type>/...'` in a source text: the type names it imports. */
export function importedTypes(source: string): string[] {
  return [...source.matchAll(/from\s+'[^']*business-modules\/([a-z_]+)\//g)].map((m) => m[1]!);
}

/** Files outside `app/` (the shells compose) and outside the type's own folder that import it. */
export function boundaryViolations(all: ReadonlyArray<{ file: string; source: string }>): string[] {
  return all.flatMap(({ file, source }) => importedTypes(source)
    .filter((type) => !file.startsWith('app/') && !file.startsWith(`business-modules/${type}/`))
    .map((type) => `${file} imports business-modules/${type}`));
}

describe('business-module boundaries', () => {
  const all = files(SRC).map((f) => ({ file: rel(f), source: readFileSync(f, 'utf8') }));

  it('scans the tree and finds the restaurant module and the shell that composes it (a floor)', () => {
    expect(all.length).toBeGreaterThanOrEqual(110);
    const names = all.map((f) => f.file);
    expect(names).toEqual(expect.arrayContaining([
      'business-modules/restaurant/admin/OpenOrders.tsx', 'business-modules/restaurant/admin/KitchensStep.tsx', 'app/admin/App.tsx']));
    const shell = all.find((f) => f.file === 'app/admin/App.tsx')!;
    expect(importedTypes(shell.source)).toEqual(expect.arrayContaining(['restaurant']));
  });

  it('no shared file imports a business type folder', () => {
    expect(boundaryViolations(all)).toEqual([]);
  });

  it('is not vacuous: a shared file and a second type that import a type folder are caught', () => {
    const synthetic = [
      { file: 'features/settings/admin/setup/Setup.tsx', source: "import { K } from '../../../../business-modules/restaurant/admin/KitchensStep.js';" },
      { file: 'business-modules/optical/admin/X.tsx', source: "import { K } from '../../restaurant/admin/KitchensStep.js';" },
      { file: 'business-modules/optical/admin/Y.tsx', source: "import { K } from '../../../business-modules/restaurant/admin/KitchensStep.js';" },
      { file: 'app/admin/App.tsx', source: "import { K } from '../../business-modules/restaurant/admin/KitchensStep.js';" },
    ];
    expect(boundaryViolations(synthetic)).toEqual([
      'features/settings/admin/setup/Setup.tsx imports business-modules/restaurant',
      'business-modules/optical/admin/Y.tsx imports business-modules/restaurant',
    ]);
  });
});

describe('the Kitchens step comes in through the shell slot', () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;
  afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); vi.unstubAllGlobals(); });

  async function show(slot: ((p: KitchensStepProps) => React.ReactElement) | undefined): Promise<{ text: string; reads: number }> {
    let reads = 0;
    vi.stubGlobal('fetch', vi.fn(async () => { reads += 1; return Response.json({ rows: [], more: false }); }));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<SetupStep api={createApi(createStore())} step="kitchens" branchId="b1" onChanged={() => undefined}
        kitchensStep={slot} />);
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return { text: host.textContent ?? '', reads };
  }

  it('renders the supplied step, handing it the branch', async () => {
    const seen: Array<string | null> = [];
    const shown = await show((p) => { seen.push(p.branchId); return <p>restaurant kitchens</p>; });
    expect(shown.text).toBe('restaurant kitchens');
    expect(seen).toContain('b1');
  });

  it('renders nothing and reads nothing when the shell supplies no step', async () => {
    const shown = await show(undefined);
    expect(shown.text).toBe('');
    expect(shown.reads).toBe(0);
  });
});
