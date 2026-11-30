import type pg from 'pg';
import {
  BUSINESS_CATEGORY_ICONS, BUSINESS_TYPES, BUSINESS_TYPE_KEYS, defaultModulesFor, isBusinessTypeKey,
  type BusinessCategoryIcon, type BusinessTypeKey,
} from '@universalpos/shared';
import { checkedModules } from './tenantModules.js';

/**
 * Business categories: the Super Admin's view of the registry and the few things they may override.
 *
 * ###########################################################################
 * THE REGISTRY (`shared/src/constants/businessTypes.ts`) IS THE ONLY DEFINITION OF A TYPE.
 *
 * This table can say four things about a registry type and nothing else: whether NEW businesses may be
 * created as it (`enabled`), its description, its icon, and the modules a new business starts with. It
 * cannot add a type, rename one, change its words, sections, theme or workflow, or make a `planned` type
 * selectable. A module list is checked against the registry's own module keys and must keep the till.
 * An unsupported combination is refused here, so configuration can never bypass what is built.
 *
 * Disabling a type stops NEW selections only. A business already of that type keeps working and keeps its
 * modules; it is the creation and the type switch that ask `categoryDisabled`.
 * ###########################################################################
 */

export class BusinessCategoryUnknownError extends Error {
  readonly statusCode = 404;
  readonly code = 'business_category_unknown';
  constructor(key: string) {
    super(`"${key}" is not a business type the registry defines.`);
    this.name = 'BusinessCategoryUnknownError';
  }
}

export class BusinessCategoryInvalidError extends Error {
  readonly statusCode = 400;
  readonly code = 'business_category_invalid';
  constructor(message: string) {
    super(message);
    this.name = 'BusinessCategoryInvalidError';
  }
}

export const DESCRIPTION_MAX = 500;

export interface BusinessCategoryView {
  readonly key: BusinessTypeKey;
  readonly label: string;
  /** The registry's honest status: available, preview or planned. */
  readonly status: string;
  readonly workflow: string;
  readonly icon: BusinessCategoryIcon;
  readonly description: string;
  readonly registryDescription: string;
  /** Effective: the override, else the registry default. Always false for a planned type. */
  readonly enabled: boolean;
  /** Can a new business be created as this type right now? (not planned, and enabled) */
  readonly selectable: boolean;
  readonly defaultModules: readonly string[];
  readonly registryModules: readonly string[];
  readonly modulesOverridden: boolean;
  /** Businesses of this type (control-plane count; never their data). */
  readonly businessCount: number;
  readonly updatedAt: string | null;
}

interface Override {
  enabled: boolean; description: string | null; icon: string | null; default_modules: string[] | null; updated_at: Date;
}

async function overrides(client: pg.ClientBase): Promise<Map<string, Override>> {
  const rows = await client.query<Override & { business_type: string }>(
    `SELECT business_type, enabled, description, icon, default_modules, updated_at FROM platform.business_category`);
  return new Map(rows.rows.map((r) => [r.business_type, r]));
}

const isIcon = (value: unknown): value is BusinessCategoryIcon =>
  typeof value === 'string' && (BUSINESS_CATEGORY_ICONS as readonly string[]).includes(value);

export async function listBusinessCategories(client: pg.ClientBase): Promise<readonly BusinessCategoryView[]> {
  const [over, counts] = [await overrides(client), await client.query<{ business_type: string; n: string }>(
    `SELECT business_type, count(*)::text AS n FROM platform.tenant GROUP BY business_type`)];
  const businessCount = new Map(counts.rows.map((r) => [r.business_type, Number(r.n)]));
  return BUSINESS_TYPE_KEYS.map((key): BusinessCategoryView => {
    const type = BUSINESS_TYPES[key];
    const row = over.get(key);
    const planned = type.status === 'planned';
    const enabled = !planned && (row?.enabled ?? true);
    return {
      key, label: type.label, status: type.status, workflow: type.workflow,
      icon: isIcon(row?.icon) ? row!.icon as BusinessCategoryIcon : type.icon,
      description: row?.description ?? type.description,
      registryDescription: type.description,
      enabled,
      selectable: enabled,
      defaultModules: row?.default_modules ?? [...type.modules],
      registryModules: [...type.modules],
      modulesOverridden: row?.default_modules != null,
      businessCount: businessCount.get(key) ?? 0,
      updatedAt: row?.updated_at.toISOString() ?? null,
    };
  });
}

/** True when the Super Admin has switched this type off for NEW businesses. A type with no row is on. */
export async function categoryDisabled(client: pg.ClientBase, key: string): Promise<boolean> {
  const row = await client.query<{ enabled: boolean }>(`SELECT enabled FROM platform.business_category WHERE business_type = $1`, [key]);
  return row.rows[0]?.enabled === false;
}

/** The modules a new business of this type starts with: the Super Admin's list, else the registry's. */
export async function defaultModulesForCategory(client: pg.ClientBase, key: string): Promise<readonly string[]> {
  const row = await client.query<{ default_modules: string[] | null }>(
    `SELECT default_modules FROM platform.business_category WHERE business_type = $1`, [key]);
  return row.rows[0]?.default_modules ?? defaultModulesFor(key);
}

export interface CategoryPatch {
  readonly enabled?: unknown;
  readonly description?: unknown;
  readonly icon?: unknown;
  /** `null` returns to the registry's own list. */
  readonly defaultModules?: unknown;
}

export async function updateBusinessCategory(
  client: pg.ClientBase, key: string, patch: CategoryPatch, actorId: string,
): Promise<BusinessCategoryView> {
  if (!isBusinessTypeKey(key)) throw new BusinessCategoryUnknownError(key);
  const type = BUSINESS_TYPES[key];
  const sets: string[] = [];
  const values: unknown[] = [key];
  const set = (column: string, value: unknown): void => { values.push(value); sets.push(`${column} = $${values.length}`); };

  // Serialises changes to the categories, so the "keep one type available" rule below cannot be
  // beaten by two Super Admins each disabling a different type at the same moment.
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('platform.business_category'))`);

  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') throw new BusinessCategoryInvalidError('enabled must be true or false.');
    if (patch.enabled && type.status === 'planned') {
      throw new BusinessCategoryInvalidError(`${type.label} is planned: its workflow is not built, so it cannot be enabled.`);
    }
    if (!patch.enabled) {
      const others = (await listBusinessCategories(client)).filter((c) => c.selectable && c.key !== key);
      if (others.length === 0) throw new BusinessCategoryInvalidError('at least one business type must stay available for new businesses.');
    }
    set('enabled', patch.enabled);
  }
  if (patch.description !== undefined) {
    if (patch.description !== null && typeof patch.description !== 'string') throw new BusinessCategoryInvalidError('description must be text.');
    const text = (patch.description ?? '').trim();
    if (text.length > DESCRIPTION_MAX) throw new BusinessCategoryInvalidError(`description may be at most ${DESCRIPTION_MAX} characters.`);
    set('description', text === '' ? null : text);
  }
  if (patch.icon !== undefined) {
    if (patch.icon !== null && !isIcon(patch.icon)) {
      throw new BusinessCategoryInvalidError(`icon must be one of: ${BUSINESS_CATEGORY_ICONS.join(', ')}.`);
    }
    set('icon', patch.icon);
  }
  if (patch.defaultModules !== undefined) {
    // Known keys only, the till always on, no repeats: the same check a tenant's own module list gets.
    set('default_modules', patch.defaultModules === null ? null : [...checkedModules(patch.defaultModules)]);
  }
  if (sets.length === 0) {
    throw new BusinessCategoryInvalidError('nothing to change: send enabled, description, icon or defaultModules.');
  }
  values.push(actorId);
  await client.query(
    `INSERT INTO platform.business_category (business_type) VALUES ($1) ON CONFLICT (business_type) DO NOTHING`, [key]);
  await client.query(
    `UPDATE platform.business_category SET ${sets.join(', ')}, updated_by_platform_user_id = $${values.length}, updated_at = now()
      WHERE business_type = $1`, values);
  return (await listBusinessCategories(client)).find((c) => c.key === key)!;
}
