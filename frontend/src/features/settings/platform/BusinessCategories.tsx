import { useCallback, useEffect, useState } from 'react';
import type { ComponentType, ReactElement } from 'react';
import {
  Cpu, Dumbbell, Glasses, Pill, Scissors, Shirt, ShoppingCart, Smartphone, Store, Utensils, Wrench,
} from 'lucide-react';
import { BUSINESS_CATEGORY_ICONS, BUSINESS_MODULE_KEYS, CORE_MODULE } from '@universalpos/shared';
import { PlatformApiError, type PlatformApi } from '../../../services/platformApi.js';
import { known, stale, unknown, type Remote } from '../../../lib/remote.js';
import { Modal, refusalMessage, selectClass } from '../../../components/platform/kit.js';
import { ConfirmDialog } from '../../../components/common/ConfirmDialog.js';
import { ListSkeleton } from '../../../components/platform/skeletons.js';
import { Button } from '@/components/ui/button.js';
import { Label } from '@/components/ui/label.js';
import { Alert, AlertDescription } from '@/components/ui/alert.js';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table.js';

/**
 * Business categories: what the platform serves, and the few things a Super Admin may change.
 *
 * The list is the registry's (`shared/src/constants/businessTypes.ts`); this screen cannot add a type or
 * make a planned one usable. It can switch a type off for NEW businesses, set its description and icon,
 * and choose the modules a new business starts with. Every change is checked and refused by the server.
 */

export interface Category {
  readonly key: string;
  readonly label: string;
  readonly status: 'available' | 'preview' | 'planned';
  readonly workflow: string;
  readonly icon: string;
  readonly description: string;
  readonly registryDescription: string;
  readonly enabled: boolean;
  readonly selectable: boolean;
  readonly defaultModules: readonly string[];
  readonly registryModules: readonly string[];
  readonly modulesOverridden: boolean;
  readonly businessCount: number;
  readonly updatedAt: string | null;
}

export const ICONS: Readonly<Record<string, ComponentType<{ className?: string }>>> = {
  utensils: Utensils, glasses: Glasses, shirt: Shirt, 'shopping-cart': ShoppingCart, smartphone: Smartphone,
  scissors: Scissors, store: Store, dumbbell: Dumbbell, pill: Pill, cpu: Cpu, wrench: Wrench,
};

const STATUS_WORDS: Readonly<Record<string, string>> = {
  available: 'Available', preview: 'Preview', planned: 'Planned',
};
const STATUS_HINT: Readonly<Record<string, string>> = {
  available: 'Its own workflow is built end to end.',
  preview: 'Can be used today on the shared order flow; its own checkout is not built yet.',
  planned: 'Defined, but its workflow is not built: it cannot be selected or enabled.',
};

const moduleLabel = (key: string): string => key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

export function BusinessCategories(props: { api: PlatformApi; canEdit: boolean }): ReactElement {
  const [rows, setRows] = useState<Remote<readonly Category[]>>(unknown<readonly Category[]>());
  const [editing, setEditing] = useState<Category | null>(null);
  const [toggling, setToggling] = useState<Category | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const read = useCallback(async (): Promise<void> => {
    try {
      setRows(known(await props.api.get<readonly Category[]>('/business-categories')));
    } catch (error) {
      setRows((current) => (error instanceof PlatformApiError && error.failure.kind === 'offline' ? stale(current)
        : unknown<readonly Category[]>(error instanceof PlatformApiError && error.failure.kind === 'refused'
          && error.failure.status === 403 ? 'not-permitted' : 'read-failed')));
    }
  }, [props.api]);
  useEffect(() => { void read(); }, [read]);

  async function change(key: string, patch: Record<string, unknown>, done: string): Promise<boolean> {
    setBusy(true); setRefusal(null); setNotice(null);
    try {
      await props.api.patch(`/business-categories/${key}`, patch);
      setNotice(done);
      await read();
      return true;
    } catch (error) {
      setRefusal(refusalMessage(error, 'nothing was changed'));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-xl font-bold tracking-tight sm:text-2xl">Business categories</h1>
        <span className="max-w-[720px] text-sm leading-relaxed text-muted-foreground">
          The kinds of business UniversalPOS serves. The list, each type&rsquo;s words, sections and look come from
          the product&rsquo;s business-type registry. A Super Admin can switch a type off for new businesses, change its
          description and icon, and choose the modules a new business starts with. Businesses already of a type are never
          changed from here.
        </span>
        <span className="max-w-[720px] text-xs leading-relaxed text-muted-foreground">
          Adding a new kind of business is a product change (a registry entry and its workflow), not a setting.
        </span>
      </div>

      {refusal !== null && <Alert variant="destructive"><AlertDescription>{refusal}</AlertDescription></Alert>}
      {notice !== null && <div role="status" className="rounded-md border border-border bg-secondary p-2.5 text-sm">{notice}</div>}

      {rows.state === 'unknown' ? (
        rows.reason === 'never-read'
          ? <ListSkeleton label="business categories" rows={6} columns={['Category', 'Status', 'Businesses', 'New businesses', 'Modules', '']} />
          : (
            <div className="rounded-lg border border-dashed border-border p-3.5 text-sm leading-relaxed text-muted-foreground">
              {rows.reason === 'not-permitted' ? 'This role cannot read business categories.'
                : 'Business categories could not be read just now, so this list is not "empty" — it is unknown.'}
              <div className="mt-2"><Button type="button" size="sm" variant="outline" onClick={() => { void read(); }}>Try again</Button></div>
            </div>
          )
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Category</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Businesses</TableHead>
                <TableHead>New businesses</TableHead><TableHead>Starts with</TableHead><TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.value.map((c) => {
                const Icon = ICONS[c.icon] ?? Store;
                return (
                  <TableRow key={c.key}>
                    <TableCell>
                      <div className="flex items-start gap-2.5">
                        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold">{c.label} <span className="font-mono text-[11px] font-normal text-muted-foreground">{c.key}</span></div>
                          <div className="max-w-[360px] text-xs text-muted-foreground">{c.description}</div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="text-xs" title={STATUS_HINT[c.status]}>{STATUS_WORDS[c.status] ?? c.status}</TableCell>
                    <TableCell className="text-right font-mono text-xs">{c.businessCount}</TableCell>
                    <TableCell className="text-xs">
                      <span className={c.selectable ? '' : 'text-muted-foreground'}>{c.status === 'planned' ? 'Not available' : c.enabled ? 'Allowed' : 'Switched off'}</span>
                    </TableCell>
                    <TableCell className="max-w-[260px] text-xs text-muted-foreground">
                      {c.defaultModules.map(moduleLabel).join(', ')}{c.modulesOverridden ? ' (changed)' : ''}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      {props.canEdit && (
                        <div className="flex justify-end gap-2">
                          {c.status !== 'planned' && (
                            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setToggling(c)}>
                              {c.enabled ? 'Switch off' : 'Switch on'}
                            </Button>
                          )}
                          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setRefusal(null); setEditing(c); }}>Edit</Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {editing !== null && (
        <EditCategory key={editing.key} category={editing} busy={busy} onClose={() => setEditing(null)}
          onSave={async (patch) => { if (await change(editing.key, patch, `${editing.label} saved.`)) setEditing(null); }} />
      )}

      <ConfirmDialog open={toggling !== null} destructive={toggling?.enabled === true}
        title={toggling?.enabled === true ? `Switch off ${toggling.label}` : `Switch on ${toggling?.label ?? ''}`}
        confirmLabel={toggling?.enabled === true ? 'Switch off' : 'Switch on'} busy={busy}
        onCancel={() => setToggling(null)}
        onConfirm={() => {
          const target = toggling!;
          void change(target.key, { enabled: !target.enabled }, `${target.label} ${target.enabled ? 'switched off for new businesses' : 'switched on'}.`)
            .then(() => setToggling(null));
        }}>
        {toggling?.enabled === true
          ? `No new business can be created as ${toggling.label}, and none can be changed to it. The ${toggling.businessCount} existing business(es) of this type keep working and are not changed. You can switch it back on.`
          : `New businesses can be created as ${toggling?.label ?? ''} again.`}
      </ConfirmDialog>
    </div>
  );
}

function EditCategory(props: {
  category: Category; busy: boolean; onClose: () => void; onSave: (patch: Record<string, unknown>) => Promise<void>;
}): ReactElement {
  const c = props.category;
  const [description, setDescription] = useState(c.description === c.registryDescription ? '' : c.description);
  const [icon, setIcon] = useState(c.icon);
  const [modules, setModules] = useState<readonly string[]>(c.defaultModules);
  const toggle = (key: string): void => {
    if (key === CORE_MODULE) return;
    setModules((held) => (held.includes(key) ? held.filter((k) => k !== key) : [...held, key]));
  };
  const sameModules = [...modules].sort().join() === [...c.registryModules].sort().join();

  function save(): void {
    void props.onSave({
      description: description.trim() === '' ? null : description.trim(),
      icon,
      // Back on the registry's own list is "no override", so a later registry change is followed.
      defaultModules: sameModules ? null : [...modules],
    });
  }

  return (
    <Modal open wide title={`Edit ${c.label}`} onClose={props.onClose} busy={props.busy}
      description={`${STATUS_WORDS[c.status] ?? c.status}. ${STATUS_HINT[c.status] ?? ''}`}
      footer={(
        <>
          <Button type="button" variant="ghost" onClick={props.onClose} disabled={props.busy}>Cancel</Button>
          <Button type="button" onClick={save} disabled={props.busy}>{props.busy ? 'Saving…' : 'Save'}</Button>
        </>
      )}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <Label htmlFor="bc-desc" className="text-xs">Description</Label>
          <textarea id="bc-desc" value={description} maxLength={500} rows={3} onChange={(e) => setDescription(e.target.value)}
            placeholder={c.registryDescription}
            className="w-full rounded-md border border-input bg-transparent px-2.5 py-2 text-sm focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
          <span className="text-[11px] text-muted-foreground">Leave empty to use the registry&rsquo;s own description.</span>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="bc-icon" className="text-xs">Icon</Label>
          <select id="bc-icon" className={selectClass} value={icon} onChange={(e) => setIcon(e.target.value)}>
            {BUSINESS_CATEGORY_ICONS.map((key) => <option key={key} value={key}>{key}</option>)}
          </select>
        </div>
        <fieldset className="flex flex-col gap-2 rounded-lg border border-border px-3 py-2.5">
          <legend className="px-1 text-xs text-muted-foreground">Modules a new {c.label} starts with</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {BUSINESS_MODULE_KEYS.map((key) => (
              <label key={key} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={modules.includes(key)} disabled={key === CORE_MODULE} onChange={() => toggle(key)} />
                {moduleLabel(key)}{key === CORE_MODULE ? ' (always on)' : ''}
              </label>
            ))}
          </div>
          <span className="text-[11px] text-muted-foreground">Only affects businesses created from now on. A new business can still be given other modules when it is created.</span>
        </fieldset>
      </div>
    </Modal>
  );
}
