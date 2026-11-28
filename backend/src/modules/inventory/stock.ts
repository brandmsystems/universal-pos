import { randomUUID } from 'node:crypto';
import type { TenantContext } from '../../database/tenantContext.js';
import { currentBusinessDate } from '../orders/session.js';
import { SetupConflictError, SetupInvalidError } from '../businesses/setup.js';

/**
 * Stock of a sold item, on the ledger that already existed (app.stock_movement, 0033).
 *
 * A menu item is TRACKED when it owns a stock item (app.product) -- one row each, base unit
 * "each", no fractions. Everything that changes a quantity is an INSERT into the append-only
 * ledger and a trigger folds it into app.stock_balance: this file never writes a balance and
 * never updates or deletes a movement. A correction is a new movement.
 *
 * Quantities are whole units. Cost is in micro-minor-units (1e-6 of a minor unit) as the ledger
 * has always held it; the API speaks minor units and converts at this edge only.
 */

const MICRO = 1_000_000;
const MAX_QTY = 1_000_000;

export class StockItemUnknownError extends Error {
  readonly statusCode = 404;
  readonly code = 'stock_item_unknown';
  constructor(itemId: string) {
    super(`no active item ${itemId} in this business`);
    this.name = 'StockItemUnknownError';
  }
}

export class StockNotTrackedError extends Error {
  readonly statusCode = 409;
  readonly code = 'stock_not_tracked';
  constructor(itemId: string) {
    super(`item ${itemId} does not track stock; switch tracking on first`);
    this.name = 'StockNotTrackedError';
  }
}

/**
 * The reasons a business can give. Seeded for every tenant the first time stock is used, so a
 * business that never tracks stock carries none. `system` reasons are written by the product
 * itself and never offered to a person.
 */
export const STOCK_REASONS = [
  { key: 'stock_correction', name: 'Stock correction', category: 'correction', kind: 'adjustment', system: false },
  { key: 'sale_returned', name: 'Returned to stock when a sold item was taken off the bill', category: 'correction', kind: 'adjustment', system: true },
  { key: 'spoilage', name: 'Spoiled or expired', category: 'spoilage', kind: 'waste', system: false },
  { key: 'breakage', name: 'Damaged or broken', category: 'breakage', kind: 'waste', system: false },
  { key: 'theft', name: 'Lost or stolen', category: 'theft', kind: 'waste', system: false },
] as const;

type ReasonKey = (typeof STOCK_REASONS)[number]['key'];

/** Idempotent: units and reasons a tenant needs before its first movement. */
export async function ensureStockSetup(context: TenantContext): Promise<void> {
  await context.client.query(
    `INSERT INTO app.unit (tenant_id, code, name, dimension) VALUES ($1, 'each', 'Each', 'count')
     ON CONFLICT DO NOTHING`, [context.tenantId]);
  for (const reason of STOCK_REASONS) {
    await context.client.query(
      `INSERT INTO app.stock_reason (id, tenant_id, key, name, category) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, key) DO NOTHING`,
      [randomUUID(), context.tenantId, reason.key, reason.name, reason.category]);
    await context.client.query(
      `INSERT INTO app.stock_reason_kind (tenant_id, reason_id, kind)
       SELECT $1, id, $3 FROM app.stock_reason WHERE tenant_id = $1 AND key = $2
       ON CONFLICT DO NOTHING`,
      [context.tenantId, reason.key, reason.kind]);
  }
}

async function reasonId(context: TenantContext, key: ReasonKey): Promise<string> {
  const found = await context.client.query<{ id: string }>(
    `SELECT id FROM app.stock_reason WHERE tenant_id = $1 AND key = $2 AND status = 'active'`,
    [context.tenantId, key]);
  if (!found.rows[0]) throw new Error(`stock reason ${key} is not seeded`);
  return found.rows[0].id;
}

function whole(value: unknown, what: string, options: { min: number; max: number }): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < options.min || value > options.max) {
    throw new SetupInvalidError(`${what} must be a whole number from ${options.min} to ${options.max}.`);
  }
  return value;
}

interface ItemRow {
  id: string; key: string; kind: string; track_stock: boolean; stock_product_id: string | null;
  purchase_price_minor: string | null;
}

async function lockItem(context: TenantContext, itemId: string): Promise<ItemRow> {
  const found = await context.client.query<ItemRow>(
    `SELECT id, key, kind, track_stock, stock_product_id, purchase_price_minor::text
       FROM app.menu_item WHERE tenant_id = $1 AND id = $2 AND status = 'active' FOR UPDATE`,
    [context.tenantId, itemId]);
  if (!found.rows[0]) throw new StockItemUnknownError(itemId);
  return found.rows[0];
}

interface MovementInput {
  readonly branchId: string;
  readonly productId: string;
  readonly kind: 'receipt' | 'consumption' | 'waste' | 'adjustment';
  readonly qty: number;
  readonly valueMicro?: number;
  readonly reasonId?: string | null;
  readonly note?: string | null;
  readonly dedupeKey?: string | null;
  readonly actorUserId?: string | null;
}

/** The one writer of a movement. The trigger prices it and folds it into the balance. */
async function insertMovement(context: TenantContext, input: MovementInput): Promise<string> {
  const id = randomUUID();
  const businessDate = await currentBusinessDate(context, input.branchId);
  await context.client.query(
    `INSERT INTO app.stock_movement
       (id, tenant_id, branch_id, product_id, business_date, kind, qty_base, value_micro,
        reason_id, note, dedupe_key, actor_user_id)
     VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10, $11, $12)`,
    [id, context.tenantId, input.branchId, input.productId, businessDate, input.kind, input.qty,
     input.valueMicro ?? 0, input.reasonId ?? null, input.note ?? null, input.dedupeKey ?? null,
     input.actorUserId ?? null]);
  return id;
}

/* ------------------------------------------------------------ tracking --- */

export interface TrackRequest {
  readonly itemId: string;
  readonly branchId: string;
  readonly openingQty?: unknown;
  readonly unitCostMinor?: unknown;
  readonly actorUserId: string;
}

/**
 * Switches stock tracking on for an item: creates its stock item, links it, and -- if the
 * business already holds some -- records the opening quantity as a receipt at its cost.
 */
export async function trackItem(
  context: TenantContext,
  request: TrackRequest,
): Promise<{ itemId: string; productId: string; openingQty: number }> {
  const item = await lockItem(context, request.itemId);
  if (item.kind === 'combo') throw new SetupInvalidError('a combo has no stock of its own; track its dishes.');
  if (item.track_stock) throw new SetupConflictError('this item already tracks stock.');
  const opening = request.openingQty === undefined ? 0 : whole(request.openingQty, 'opening quantity', { min: 0, max: MAX_QTY });
  const cost = request.unitCostMinor === undefined || request.unitCostMinor === null
    ? Number(item.purchase_price_minor ?? 0)
    : whole(request.unitCostMinor, 'unit cost', { min: 0, max: 100_000_000 });

  await ensureStockSetup(context);
  const productId = randomUUID();
  await context.client.query(
    `INSERT INTO app.product (id, tenant_id, key, name, base_unit_code, base_scale)
     SELECT $1, $2, 'item_' || mi.key, mi.name, 'each', 0
       FROM app.menu_item mi WHERE mi.tenant_id = $2 AND mi.id = $3`,
    [productId, context.tenantId, item.id]);
  await context.client.query(
    `UPDATE app.menu_item SET track_stock = true, stock_product_id = $3 WHERE tenant_id = $1 AND id = $2`,
    [context.tenantId, item.id, productId]);
  if (opening > 0) {
    await insertMovement(context, {
      branchId: request.branchId, productId, kind: 'receipt', qty: opening, valueMicro: opening * cost * MICRO,
      note: 'opening stock', dedupeKey: `open:${item.id}:${request.branchId}`, actorUserId: request.actorUserId,
    });
  }
  return { itemId: item.id, productId, openingQty: opening };
}

/* --------------------------------------------------------- adjustments --- */

export interface AdjustRequest {
  readonly itemId: string;
  readonly branchId: string;
  readonly qty: unknown;
  readonly reasonKey?: unknown;
  readonly note?: unknown;
  readonly dedupeKey?: string | null;
  readonly actorUserId: string;
}

export interface MovementResult {
  readonly movementId: string;
  readonly itemId: string;
  readonly qty: number;
  readonly onHand: number;
}

async function onHand(context: TenantContext, branchId: string, productId: string): Promise<number> {
  const row = await context.client.query<{ qty_base: string }>(
    `SELECT qty_base::text FROM app.stock_balance WHERE tenant_id = $1 AND branch_id = $2 AND product_id = $3`,
    [context.tenantId, branchId, productId]);
  return Number(row.rows[0]?.qty_base ?? 0);
}

function noteOf(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 300) throw new SetupInvalidError('note must be text of at most 300 characters.');
  return value;
}

async function trackedProduct(context: TenantContext, itemId: string): Promise<string> {
  const item = await lockItem(context, itemId);
  if (!item.track_stock || item.stock_product_id === null) throw new StockNotTrackedError(itemId);
  return item.stock_product_id;
}

/** A signed correction (stock found, or stock that is not there). A reason is required. */
export async function adjustStock(context: TenantContext, request: AdjustRequest): Promise<MovementResult> {
  const qty = whole(request.qty, 'quantity', { min: -MAX_QTY, max: MAX_QTY });
  if (qty === 0) throw new SetupInvalidError('quantity must not be zero.');
  const reasonKey = request.reasonKey ?? 'stock_correction';
  if (reasonKey !== 'stock_correction') throw new SetupInvalidError('choose a listed reason.');
  const productId = await trackedProduct(context, request.itemId);
  await ensureStockSetup(context);
  const movementId = await insertMovement(context, {
    branchId: request.branchId, productId, kind: 'adjustment', qty, reasonId: await reasonId(context, 'stock_correction'),
    note: noteOf(request.note), dedupeKey: request.dedupeKey ?? null, actorUserId: request.actorUserId,
  });
  return { movementId, itemId: request.itemId, qty, onHand: await onHand(context, request.branchId, productId) };
}

/** Stock written off: spoiled, broken, lost. Always a reduction; the reason is chosen from a list. */
export async function wasteStock(context: TenantContext, request: AdjustRequest): Promise<MovementResult> {
  const qty = whole(request.qty, 'quantity', { min: 1, max: MAX_QTY });
  const key = request.reasonKey;
  const allowed = STOCK_REASONS.filter((r) => r.kind === 'waste').map((r) => r.key as string);
  if (typeof key !== 'string' || !allowed.includes(key)) throw new SetupInvalidError(`reason must be one of: ${allowed.join(', ')}.`);
  const productId = await trackedProduct(context, request.itemId);
  await ensureStockSetup(context);
  const movementId = await insertMovement(context, {
    branchId: request.branchId, productId, kind: 'waste', qty: -qty, reasonId: await reasonId(context, key as ReasonKey),
    note: noteOf(request.note), dedupeKey: request.dedupeKey ?? null, actorUserId: request.actorUserId,
  });
  return { movementId, itemId: request.itemId, qty: -qty, onHand: await onHand(context, request.branchId, productId) };
}

/* ---------------------------------------------------------------- sales --- */

/**
 * Called when a bill is generated for these order lines: each tracked line leaves stock, ONCE
 * (the movement is keyed by the order line, so a split bill or a reissued bill never takes it
 * twice). The quantity is what is still sold: the line's quantity less anything voided before
 * the bill.
 */
export async function deductSoldLines(
  context: TenantContext,
  request: { branchId: string; orderLineIds: readonly string[]; actorUserId: string },
): Promise<number> {
  if (request.orderLineIds.length === 0) return 0;
  const lines = await context.client.query<{ id: string; stock_product_id: string; net: string }>(
    `SELECT ol.id, mi.stock_product_id, (ol.quantity + COALESCE(sum(adj.quantity), 0))::text AS net
       FROM app.order_line ol
       JOIN app.menu_item mi ON mi.tenant_id = ol.tenant_id AND mi.id = ol.menu_item_id
       LEFT JOIN app.order_line adj ON adj.tenant_id = ol.tenant_id AND adj.adjusts_line_id = ol.id
      WHERE ol.tenant_id = $1 AND ol.id = ANY($2::uuid[]) AND ol.kind = 'item' AND mi.track_stock
        AND NOT EXISTS (SELECT 1 FROM app.stock_movement m
                         WHERE m.tenant_id = ol.tenant_id AND m.dedupe_key = 'sale:' || ol.id::text)
      GROUP BY ol.id, mi.stock_product_id, ol.quantity
     HAVING ol.quantity + COALESCE(sum(adj.quantity), 0) > 0`,
    [context.tenantId, request.orderLineIds]);
  for (const line of lines.rows) {
    await insertMovement(context, {
      branchId: request.branchId, productId: line.stock_product_id, kind: 'consumption', qty: -Number(line.net),
      dedupeKey: `sale:${line.id}`, actorUserId: request.actorUserId,
    });
  }
  return lines.rows.length;
}

/**
 * A line that was already billed (and so already left stock) has some quantity taken off:
 * that quantity goes back. A line never billed has nothing to return.
 */
export async function returnVoidedStock(
  context: TenantContext,
  request: { voidLineId: string; orderLineId: string; branchId: string; quantity: number; actorUserId: string },
): Promise<boolean> {
  const sold = await context.client.query<{ stock_product_id: string }>(
    `SELECT mi.stock_product_id
       FROM app.order_line ol
       JOIN app.menu_item mi ON mi.tenant_id = ol.tenant_id AND mi.id = ol.menu_item_id
      WHERE ol.tenant_id = $1 AND ol.id = $2 AND mi.track_stock
        AND EXISTS (SELECT 1 FROM app.stock_movement m
                     WHERE m.tenant_id = ol.tenant_id AND m.dedupe_key = 'sale:' || ol.id::text)`,
    [context.tenantId, request.orderLineId]);
  const row = sold.rows[0];
  if (!row) return false;
  await ensureStockSetup(context);
  await insertMovement(context, {
    branchId: request.branchId, productId: row.stock_product_id, kind: 'adjustment', qty: request.quantity,
    reasonId: await reasonId(context, 'sale_returned'), dedupeKey: `void:${request.voidLineId}`,
    actorUserId: request.actorUserId,
  });
  return true;
}

/* ---------------------------------------------------------------- reads --- */

export interface StockLevel {
  readonly itemId: string;
  readonly name: string;
  readonly sku: string | null;
  readonly brand: string | null;
  readonly onHand: number;
  readonly reorderLevel: number | null;
  readonly low: boolean;
  readonly valueMinor: number;
  readonly purchasePriceMinor: number | null;
  readonly priceMinor: number;
}

/** Every tracked item with its quantity at one branch (0 when nothing has moved), low ones flagged. */
export async function stockLevels(
  context: TenantContext,
  request: { branchId: string; lowOnly?: boolean; search?: string | null },
): Promise<readonly StockLevel[]> {
  const search = request.search?.trim() ? `%${request.search.trim().toLowerCase()}%` : null;
  const result = await context.client.query<{
    id: string; name: string; sku: string | null; brand: string | null; on_hand: string;
    reorder_level: string | null; value_micro: string; purchase_price_minor: string | null; price_minor: string;
  }>(
    `SELECT mi.id, mi.name, mi.sku, b.name AS brand, COALESCE(sb.qty_base, 0)::text AS on_hand,
            mi.reorder_level::text, COALESCE(sb.value_micro, 0)::text AS value_micro,
            mi.purchase_price_minor::text, mi.price_minor::text
       FROM app.menu_item mi
       LEFT JOIN app.brand b ON b.tenant_id = mi.tenant_id AND b.id = mi.brand_id
       LEFT JOIN app.stock_balance sb
         ON sb.tenant_id = mi.tenant_id AND sb.product_id = mi.stock_product_id AND sb.branch_id = $2
      WHERE mi.tenant_id = $1 AND mi.track_stock AND mi.status = 'active'
        AND ($3::text IS NULL OR lower(mi.name) LIKE $3 OR lower(COALESCE(mi.sku, '')) LIKE $3)
      ORDER BY mi.name`,
    [context.tenantId, request.branchId, search]);
  const rows = result.rows.map((r): StockLevel => {
    const onHandQty = Number(r.on_hand);
    const reorder = r.reorder_level === null ? null : Number(r.reorder_level);
    return {
      itemId: r.id, name: r.name, sku: r.sku, brand: r.brand, onHand: onHandQty, reorderLevel: reorder,
      low: reorder !== null && onHandQty <= reorder,
      valueMinor: Math.round(Number(r.value_micro) / MICRO),
      purchasePriceMinor: r.purchase_price_minor === null ? null : Number(r.purchase_price_minor),
      priceMinor: Number(r.price_minor),
    };
  });
  return request.lowOnly ? rows.filter((row) => row.low) : rows;
}

export interface MovementRow {
  readonly id: string;
  readonly itemId: string | null;
  readonly itemName: string | null;
  readonly kind: string;
  readonly qty: number;
  readonly valueMinor: number;
  readonly reason: string | null;
  readonly note: string | null;
  readonly occurredAt: string;
  readonly businessDate: string;
}

export async function movementHistory(
  context: TenantContext,
  request: { branchId: string; itemId?: string | null; limit?: number },
): Promise<readonly MovementRow[]> {
  const limit = Math.min(Math.max(Math.trunc(request.limit ?? 50), 1), 200);
  const result = await context.client.query<{
    id: string; item_id: string | null; item_name: string | null; kind: string; qty_base: string; value_micro: string;
    reason: string | null; note: string | null; occurred_at: Date; business_date: string;
  }>(
    `SELECT m.id, mi.id AS item_id, mi.name AS item_name, m.kind, m.qty_base::text, m.value_micro::text,
            r.name AS reason, m.note, m.occurred_at, m.business_date::text
       FROM app.stock_movement m
       LEFT JOIN app.menu_item mi ON mi.tenant_id = m.tenant_id AND mi.stock_product_id = m.product_id
       LEFT JOIN app.stock_reason r ON r.tenant_id = m.tenant_id AND r.id = m.reason_id
      WHERE m.tenant_id = $1 AND m.branch_id = $2 AND ($3::uuid IS NULL OR mi.id = $3)
      ORDER BY m.occurred_at DESC, m.id DESC
      LIMIT $4`,
    [context.tenantId, request.branchId, request.itemId ?? null, limit]);
  return result.rows.map((r) => ({
    id: r.id, itemId: r.item_id, itemName: r.item_name, kind: r.kind, qty: Number(r.qty_base),
    valueMinor: Math.round(Number(r.value_micro) / MICRO), reason: r.reason, note: r.note,
    occurredAt: r.occurred_at.toISOString(), businessDate: r.business_date,
  }));
}

/** The reasons a person may pick, by kind. System reasons are never offered. */
export function offeredReasons(): { adjustment: readonly { key: string; name: string }[]; waste: readonly { key: string; name: string }[] } {
  const of = (kind: string) => STOCK_REASONS.filter((r) => r.kind === kind && !r.system).map((r) => ({ key: r.key as string, name: r.name }));
  return { adjustment: of('adjustment'), waste: of('waste') };
}
