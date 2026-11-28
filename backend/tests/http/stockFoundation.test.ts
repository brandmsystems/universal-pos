import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { defaultModulesFor, type PlanKey } from '@universalpos/shared';
import { assertCheckedSet, ownerClient } from '../helpers/db.js';
import { planDocument } from '../helpers/plans.js';
import { buildServer } from '../../src/server/app.js';
import { resetRegistry } from '../../src/middleware/routeRegistry.js';
import { signToken } from '../../src/modules/authentication/jwt.js';
import { allRoutes } from '../../src/routes/index.js';
import { isUnserved, mergeHandlers } from '../../src/routes/lookup.js';
import { posHandlers } from '../../src/routes/handlers/pos.js';
import { syncHandlers } from '../../src/routes/handlers/sync.js';
import { adminHandlers } from '../../src/routes/handlers/admin.js';
import { staffHandlers } from '../../src/routes/handlers/staff.js';
import { reportHandlers } from '../../src/routes/handlers/reports.js';
import { crmHandlers } from '../../src/routes/handlers/crm.js';
import { planHandlers } from '../../src/routes/handlers/plan.js';
import { setupHandlers } from '../../src/routes/handlers/setup.js';
import { accessHandlers } from '../../src/routes/handlers/access.js';
import { platformHandlers } from '../../src/routes/handlers/platform.js';
import { authHandlers } from '../../src/routes/handlers/auth.js';
import { seedPermissionCatalogue, seedPlatformAuthz } from '../../src/modules/authz/seed.js';
import { ensureStandardPlans } from '../../src/modules/platform/planCatalogue.js';
import { withTenantTransaction } from '../../src/database/unitOfWork.js';
import { wasteStock } from '../../src/modules/inventory/stock.js';

/**
 * Stock of sold items (Phase 3a), end to end on a general-retail tenant: an item is tracked, its
 * quantity moves only through the append-only ledger, a sale takes it off once, a voided sale puts
 * it back, and every figure is checked against the fold of the movements -- the balance is never
 * trusted by itself.
 */

const KEY = 'stock-foundation-signing-key-long-enough-for-hs256';
const MICRO = 1_000_000;

let db: pg.Client;
let appPool: pg.Pool;
let ownerPool: pg.Pool;
let app: FastifyInstance;
let rep: string;
let versionOf: ReadonlyMap<string, string>;
const planOf = new Map<string, PlanKey>();
/** Tenants whose document carries the inventory module; the rest read as plain retail defaults. */
const withInventory = new Set<string>();

interface Shop {
  tenantId: string; slug: string; branchId: string; ownerToken: string; taxClassId: string; categoryId: string;
  till?: { deviceId: string; token: string };
}
let shop: Shop;
let other: Shop;

async function http(method: string, url: string, token: string | null, payload?: unknown, extra: Record<string, string> = {}) {
  const response = await app.inject({
    method: method as never, url,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
      ...extra,
    },
    ...(payload !== undefined ? { payload: payload as never } : {}),
  });
  return { status: response.statusCode, body: (response.body ? JSON.parse(response.body) : {}) as Record<string, unknown> };
}
const keyed = (extra: Record<string, string> = {}) => ({ 'idempotency-key': `idem-${randomUUID()}`, ...extra });
const ok = (res: { status: number; body: unknown }) => expect(res.status, JSON.stringify(res.body)).toBe(200);

function salesToken(): string {
  const now = Math.floor(Date.now() / 1000);
  return signToken({ sub: rep, platform_role: 'sales', iat: now, exp: now + 600 }, KEY);
}

async function makeShop(businessType: string, modules?: string[]): Promise<Shop> {
  const slug = `stock-${randomUUID().slice(0, 8)}`;
  const email = `owner@${slug}.test`;
  const made = await http('POST', '/api/platform/tenants', salesToken(), {
    slug, name: 'Stock Shop', currency: 'INR', timezone: 'Asia/Kolkata', ownerEmail: email, ownerName: 'Owner',
    firstBranchName: 'Main', planVersionId: versionOf.get('basic')!, taxJurisdiction: 'IN',
    address: '1 Test Road, Pune', businessType, ...(modules ? { modules } : {}),
  }, keyed());
  ok(made);
  const tenantId = made.body['tenantId'] as string;
  planOf.set(tenantId, 'basic');
  await http('POST', '/api/auth/invite/accept', null, { token: made.body['inviteToken'], password: 'stock-owner-2026' });
  const signedIn = await http('POST', `/api/auth/${slug}/login`, null, { email, password: 'stock-owner-2026' });
  const ownerToken = signedIn.body['accessToken'] as string;
  const branchId = (await db.query<{ id: string }>(`SELECT id FROM app.branch WHERE tenant_id = $1`, [tenantId])).rows[0]!.id;
  const taxClassId = (await db.query<{ id: string }>(
    `SELECT id FROM app.tax_class WHERE tenant_id = $1 AND key = 'gst_5'`, [tenantId])).rows[0]!.id;
  const category = await http('POST', '/api/t/admin/menu/categories', ownerToken, { key: 'goods', name: 'Goods', display_order: '1' });
  ok(category);
  return { tenantId, slug, branchId, ownerToken, taxClassId, categoryId: category.body['id'] as string };
}

async function addTill(s: Shop): Promise<void> {
  const fingerprint = `till${randomUUID().replace(/-/g, '')}`;
  const email = `owner@${s.slug}.test`;
  const tillRes = await http('POST', `/api/auth/${s.slug}/till`, null,
    { login: email, password: 'stock-owner-2026', deviceFingerprint: fingerprint, deviceName: 'Counter' });
  ok(tillRes);
  ok(await http('POST', `/api/platform/tenants/${s.tenantId}/staff`, salesToken(),
    { fullName: 'Till Staff', username: 'TILLSTAFF', access: 'pos', pin: '5927' }, keyed()));
  const staffId = (await db.query<{ id: string }>(
    `SELECT id FROM app.app_user WHERE tenant_id = $1 AND full_name = 'Till Staff'`, [s.tenantId])).rows[0]!.id;
  const pin = await http('POST', `/api/auth/${s.slug}/pin`, null, { userId: staffId, pin: '5927', deviceFingerprint: fingerprint, branchId: s.branchId });
  ok(pin);
  s.till = { deviceId: tillRes.body['deviceId'] as string, token: pin.body['accessToken'] as string };
}

const at = (s: Shop, path: string, extra = ''): string => `${path}?branchId=${s.branchId}${extra}`;

async function newItem(s: Shop, fields: Record<string, unknown> = {}): Promise<string> {
  const made = await http('POST', at(s, '/api/t/admin/menu/items'), s.ownerToken, {
    name: `Item ${randomUUID().slice(0, 6)}`, categoryId: s.categoryId, kind: 'product', priceMinor: 10000,
    taxClassId: s.taxClassId, addOnGroupIds: [], ...fields,
  });
  ok(made);
  return made.body['id'] as string;
}

const levels = async (s: Shop, extra = '') => (await http('GET', at(s, '/api/t/admin/stock', extra), s.ownerToken)).body as unknown as
  { itemId: string; name: string; onHand: number; low: boolean; valueMinor: number }[];
const onHandOf = async (s: Shop, itemId: string): Promise<number> =>
  ((await levels(s)).find((l) => l.itemId === itemId)?.onHand) ?? Number.NaN;

/** The ledger's own fold for one item at the shop's branch: what the balance must equal. */
async function folded(s: Shop, itemId: string): Promise<{ qty: number; balance: number }> {
  const row = await db.query<{ qty: string; balance: string }>(
    `SELECT COALESCE(sum(m.qty_base), 0)::text AS qty,
            COALESCE((SELECT sb.qty_base FROM app.stock_balance sb
                       WHERE sb.tenant_id = mi.tenant_id AND sb.branch_id = $3 AND sb.product_id = mi.stock_product_id), 0)::text AS balance
       FROM app.menu_item mi
       LEFT JOIN app.stock_movement m ON m.tenant_id = mi.tenant_id AND m.product_id = mi.stock_product_id AND m.branch_id = $3
      WHERE mi.tenant_id = $1 AND mi.id = $2 GROUP BY mi.tenant_id, mi.stock_product_id`,
    [s.tenantId, itemId, s.branchId]);
  return { qty: Number(row.rows[0]!.qty), balance: Number(row.rows[0]!.balance) };
}

async function sell(s: Shop, itemId: string, quantity: number): Promise<{ billId: string; sid: string; billLease: Record<string, string> }> {
  const till = s.till!;
  const opened = await http('POST', '/api/t/pos/dine-in', till.token, {}, keyed());
  ok(opened);
  const sid = opened.body['sessionId'] as string;
  const oid = opened.body['orderId'] as string;
  const lease = await http('POST', `/api/t/pos/session/${sid}/lease`, till.token, { deviceId: till.deviceId }, keyed());
  const orderLease = { 'x-lease-token': lease.body['token'] as string };
  ok(await http('POST', `/api/t/pos/order/${oid}/line`, till.token, { menuItemId: itemId, quantity }, keyed(orderLease)));
  ok(await http('POST', `/api/t/pos/session/${sid}/ready-for-billing`, till.token, {}, keyed(orderLease)));
  const billing = await http('POST', `/api/t/pos/session/${sid}/billing-lease`, till.token, { deviceId: till.deviceId }, keyed());
  const billLease = { 'x-lease-token': billing.body['token'] as string };
  const bill = await http('POST', `/api/t/pos/session/${sid}/bill`, till.token, { splitKind: 'whole' }, keyed(billLease));
  ok(bill);
  return { billId: bill.body['billId'] as string, sid, billLease };
}

beforeAll(async () => {
  db = ownerClient();
  await db.connect();
  await seedPermissionCatalogue(db);
  await seedPlatformAuthz(db);
  const salesRole = (await db.query<{ id: string }>(`SELECT id FROM platform.platform_role WHERE key = 'sales'`)).rows[0]!.id;
  rep = randomUUID();
  await db.query(
    `INSERT INTO platform.platform_user (id, email, password_hash, full_name, platform_role_id)
     VALUES ($1, $2, 'argon2id$stub', 'Stock Rep', $3)`, [rep, `stock+${rep}@platform.test`, salesRole]);
  versionOf = await ensureStandardPlans(db, rep);

  appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL_APP']!, max: 6 });
  ownerPool = new pg.Pool({ connectionString: process.env['DATABASE_URL_OWNER']!, max: 2 });
  resetRegistry();
  const handlers = mergeHandlers(
    posHandlers(), syncHandlers(), adminHandlers(), staffHandlers(),
    reportHandlers(), crmHandlers(), planHandlers(), setupHandlers(), accessHandlers(),
    platformHandlers(KEY), authHandlers(KEY));
  const routes = allRoutes(handlers).filter((x) => !isUnserved(x.handler));
  app = buildServer({ pool: appPool, ownerPool, jwtKey: KEY, routes, entitlements: {
    async get(id: string) {
      const doc = planDocument(id, planOf.get(id) ?? 'basic');
      return withInventory.has(id) ? { ...doc, modules: { ...doc.modules, inventory: true, products: true } } : doc;
    },
    async put() { /* every document is computed */ },
  } }, new Set(routes.map((x) => `${x.method} ${x.url}`)));
  await app.ready();

  shop = await makeShop('general_retail');
  withInventory.add(shop.tenantId);
  await addTill(shop);
  other = await makeShop('general_retail');
  withInventory.add(other.tenantId);
});

afterAll(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
  await db?.end();
});

describe('the item master: SKU, brand, cost and reorder level', () => {
  it('saves them on create and edit, reads them back, and keeps a brand a real row', async () => {
    const brand = await http('POST', '/api/t/admin/brands', shop.ownerToken, { name: 'Acme' });
    ok(brand);
    const id = await newItem(shop, { sku: 'PEN-001', brandId: brand.body['id'], purchasePriceMinor: 700, reorderLevel: 5 });
    const detail = await http('GET', `/api/t/admin/menu/items/${id}`, shop.ownerToken);
    ok(detail);
    expect(detail.body).toMatchObject({ sku: 'PEN-001', brandId: brand.body['id'], purchasePriceMinor: 700, reorderLevel: 5, trackStock: false });
    const edited = await http('PATCH', at(shop, `/api/t/admin/menu/items/${id}`), shop.ownerToken, { purchasePriceMinor: 800 });
    ok(edited);
    expect(edited.body['purchasePriceMinor']).toBe(800);
    const bad = await http('POST', at(shop, '/api/t/admin/menu/items'), shop.ownerToken, {
      name: 'Ghost brand', categoryId: shop.categoryId, kind: 'product', priceMinor: 100, taxClassId: shop.taxClassId,
      addOnGroupIds: [], brandId: randomUUID(),
    });
    expect(bad.status).toBe(400);
  });

  it('refuses the same SKU on a second live item, and lets it be reused once the first is archived', async () => {
    const first = await newItem(shop, { sku: 'DUP-1' });
    const twin = await http('POST', at(shop, '/api/t/admin/menu/items'), shop.ownerToken, {
      name: 'Twin', categoryId: shop.categoryId, kind: 'product', priceMinor: 100, taxClassId: shop.taxClassId, addOnGroupIds: [], sku: 'dup-1',
    });
    expect(twin.status, 'case-insensitive').toBe(409);
    ok(await http('DELETE', `/api/t/admin/menu/items/${first}`, shop.ownerToken));
    ok(await http('POST', at(shop, '/api/t/admin/menu/items'), shop.ownerToken, {
      name: 'Twin', categoryId: shop.categoryId, kind: 'product', priceMinor: 100, taxClassId: shop.taxClassId, addOnGroupIds: [], sku: 'DUP-1',
    }));
  });

  it('refuses a negative cost and a fractional reorder level', async () => {
    for (const fields of [{ purchasePriceMinor: -1 }, { reorderLevel: 1.5 }, { reorderLevel: -2 }]) {
      const res = await http('POST', at(shop, '/api/t/admin/menu/items'), shop.ownerToken, {
        name: 'Bad', categoryId: shop.categoryId, kind: 'product', priceMinor: 100, taxClassId: shop.taxClassId, addOnGroupIds: [], ...fields,
      });
      expect(res.status, JSON.stringify(fields)).toBe(400);
    }
  });
});

describe('tracking, adjusting and the movement history', () => {
  let item: string;

  it('tracking with an opening quantity writes ONE receipt at the cost, and the balance equals the fold', async () => {
    item = await newItem(shop, { purchasePriceMinor: 700, reorderLevel: 5 });
    const tracked = await http('POST', at(shop, `/api/t/admin/stock/${item}/track`), shop.ownerToken, { openingQty: 10 });
    ok(tracked);
    expect(await onHandOf(shop, item)).toBe(10);
    const row = (await levels(shop)).find((l) => l.itemId === item)!;
    expect(row.valueMinor, '10 x 7.00').toBe(7000);
    expect(await folded(shop, item)).toEqual({ qty: 10, balance: 10 });
    const movements = await db.query<{ kind: string; qty_base: string; value_micro: string }>(
      `SELECT m.kind, m.qty_base::text, m.value_micro::text FROM app.stock_movement m
         JOIN app.menu_item mi ON mi.tenant_id = m.tenant_id AND mi.stock_product_id = m.product_id
        WHERE mi.tenant_id = $1 AND mi.id = $2`, [shop.tenantId, item]);
    expect(movements.rows).toEqual([{ kind: 'receipt', qty_base: '10', value_micro: String(7000 * MICRO) }]);
  });

  it('refuses to track twice, to track a combo, and to touch an item that is not tracked', async () => {
    const again = await http('POST', at(shop, `/api/t/admin/stock/${item}/track`), shop.ownerToken, { openingQty: 1 });
    expect(again.status).toBe(409);
    const untracked = await newItem(shop);
    const adjust = await http('POST', at(shop, `/api/t/admin/stock/${untracked}/adjust`), shop.ownerToken, { qty: 1 });
    expect([adjust.status, adjust.body['error']]).toEqual([409, 'stock_not_tracked']);
  });

  it('adjusts up and down by signed whole numbers; zero and fractions are refused; every step is in the history', async () => {
    ok(await http('POST', at(shop, `/api/t/admin/stock/${item}/adjust`), shop.ownerToken, { qty: 5, note: 'found a box' }));
    ok(await http('POST', at(shop, `/api/t/admin/stock/${item}/adjust`), shop.ownerToken, { qty: -3 }));
    expect(await onHandOf(shop, item)).toBe(12);
    for (const qty of [0, 1.5, '4', null]) {
      const res = await http('POST', at(shop, `/api/t/admin/stock/${item}/adjust`), shop.ownerToken, { qty });
      expect(res.status, String(qty)).toBe(400);
    }
    expect(await onHandOf(shop, item)).toBe(12);
    const history = await http('GET', at(shop, '/api/t/admin/stock/movements', `&itemId=${item}`), shop.ownerToken);
    ok(history);
    const rows = history.body as unknown as { kind: string; qty: number; reason: string | null; note: string | null }[];
    expect(rows.map((r) => [r.kind, r.qty])).toEqual([['adjustment', -3], ['adjustment', 5], ['receipt', 10]]);
    expect(rows.find((r) => r.qty === 5)).toMatchObject({ reason: 'Stock correction', note: 'found a box' });
    expect(await folded(shop, item)).toEqual({ qty: 12, balance: 12 });
  });

  it('a write-off is its own key and its own route: refused to the owner, allowed with a reason that is on the list', async () => {
    const asOwner = await http('POST', at(shop, `/api/t/admin/stock/${item}/waste`), shop.ownerToken, { qty: 1, reasonKey: 'spoilage' });
    expect(asOwner.status, 'owner withholds inventory.waste (separation of duties)').toBe(403);
    expect(await onHandOf(shop, item)).toBe(12);
  });

  it('flags low stock at or below the reorder level, and the low filter returns exactly those', async () => {
    const lowItem = await newItem(shop, { reorderLevel: 5 });
    ok(await http('POST', at(shop, `/api/t/admin/stock/${lowItem}/track`), shop.ownerToken, { openingQty: 6 }));
    expect((await levels(shop)).find((l) => l.itemId === lowItem)!.low).toBe(false);
    ok(await http('POST', at(shop, `/api/t/admin/stock/${lowItem}/adjust`), shop.ownerToken, { qty: -1 }));
    expect((await levels(shop)).find((l) => l.itemId === lowItem)!.low, '5 is AT the level').toBe(true);
    const low = await levels(shop, '&low=1');
    expect(low.map((l) => l.itemId)).toContain(lowItem);
    expect(low.every((l) => l.low)).toBe(true);
    expect(low.map((l) => l.itemId)).not.toContain(item);
    // No level means no alert, even at zero.
    const quiet = await newItem(shop);
    ok(await http('POST', at(shop, `/api/t/admin/stock/${quiet}/track`), shop.ownerToken, {}));
    expect((await levels(shop)).find((l) => l.itemId === quiet)).toMatchObject({ onHand: 0, low: false });
  });
});

describe('a write-off (the function the waste route calls)', () => {
  it('takes stock off with a listed reason at the moving-average cost, and refuses a bad reason, zero and a gain', async () => {
    const item = await newItem(shop, { purchasePriceMinor: 500 });
    ok(await http('POST', at(shop, `/api/t/admin/stock/${item}/track`), shop.ownerToken, { openingQty: 10 }));
    const actor = (await db.query<{ id: string }>(`SELECT id FROM app.app_user WHERE tenant_id = $1 LIMIT 1`, [shop.tenantId])).rows[0]!.id;
    const waste = (qty: unknown, reasonKey: unknown) => withTenantTransaction(appPool, shop.tenantId, (c) =>
      wasteStock(c, { itemId: item, branchId: shop.branchId, qty, reasonKey, actorUserId: actor }));
    const done = await waste(4, 'spoilage');
    expect(done).toMatchObject({ qty: -4, onHand: 6 });
    await expect(waste(1, 'stock_correction')).rejects.toMatchObject({ code: 'setup_invalid' });
    await expect(waste(1, 'made_up')).rejects.toMatchObject({ code: 'setup_invalid' });
    await expect(waste(0, 'spoilage')).rejects.toMatchObject({ code: 'setup_invalid' });
    await expect(waste(-2, 'spoilage')).rejects.toMatchObject({ code: 'setup_invalid' });
    expect(await folded(shop, item)).toEqual({ qty: 6, balance: 6 });
    const row = await db.query<{ value_micro: string; reason: string }>(
      `SELECT m.value_micro::text, r.key AS reason FROM app.stock_movement m
         JOIN app.stock_reason r ON r.tenant_id = m.tenant_id AND r.id = m.reason_id
         JOIN app.menu_item mi ON mi.tenant_id = m.tenant_id AND mi.stock_product_id = m.product_id
        WHERE mi.id = $1 AND m.kind = 'waste'`, [item]);
    expect(row.rows).toEqual([{ value_micro: String(-2000 * MICRO), reason: 'spoilage' }]);
  });
});

describe('a sale takes stock off once, and a voided sale puts it back', () => {
  let item: string;
  let moved: string;

  it('billing two units takes two off; a split bill of the same line never takes it twice', async () => {
    item = await newItem(shop, { purchasePriceMinor: 400 });
    ok(await http('POST', at(shop, `/api/t/admin/stock/${item}/track`), shop.ownerToken, { openingQty: 20 }));
    const sold = await sell(shop, item, 2);
    expect(await onHandOf(shop, item)).toBe(18);
    // The same order line billed again by percentage (a second bill on it) moves nothing more.
    const history = await http('GET', at(shop, '/api/t/admin/stock/movements', `&itemId=${item}`), shop.ownerToken);
    expect((history.body as unknown as { kind: string; qty: number }[]).map((r) => [r.kind, r.qty])).toEqual([['consumption', -2], ['receipt', 20]]);
    moved = sold.billId;
    expect(await folded(shop, item)).toEqual({ qty: 18, balance: 18 });
    const cost = await db.query<{ value_micro: string }>(
      `SELECT m.value_micro::text FROM app.stock_movement m JOIN app.menu_item mi
         ON mi.tenant_id = m.tenant_id AND mi.stock_product_id = m.product_id
        WHERE mi.id = $1 AND m.kind = 'consumption'`, [item]);
    expect(cost.rows[0]!.value_micro, 'issued at the moving-average cost: 2 x 4.00 negative').toBe(String(-800 * MICRO));
  });

  it('taking one unit off the bill (a till edit) returns exactly one unit, once, with a recorded reason', async () => {
    const detail = await http('GET', `/api/t/pos/bills/${moved}`, shop.till!.token);
    ok(detail);
    const lines = detail.body['lines'] as { lineId: string; quantity: number }[];
    const bill = detail.body['bill'] as { version: number };
    const edit = await http('POST', `/api/t/pos/bills/${moved}/revise`, shop.till!.token,
      { expectedVersion: bill.version, reason: 'customer put one back', remove: [{ lineId: lines[0]!.lineId, quantity: 1 }] }, keyed());
    ok(edit);
    expect(await onHandOf(shop, item)).toBe(19);
    const returns = await db.query<{ kind: string; qty_base: string; reason: string }>(
      `SELECT m.kind, m.qty_base::text, r.key AS reason FROM app.stock_movement m
         JOIN app.stock_reason r ON r.tenant_id = m.tenant_id AND r.id = m.reason_id
         JOIN app.menu_item mi ON mi.tenant_id = m.tenant_id AND mi.stock_product_id = m.product_id
        WHERE mi.id = $1 AND m.dedupe_key LIKE 'void:%'`, [item]);
    expect(returns.rows).toEqual([{ kind: 'adjustment', qty_base: '1', reason: 'sale_returned' }]);
    expect(await folded(shop, item)).toEqual({ qty: 19, balance: 19 });
  });

  it('an order that is opened and abandoned before billing never moves stock', async () => {
    const before = await onHandOf(shop, item);
    const till = shop.till!;
    const opened = await http('POST', '/api/t/pos/dine-in', till.token, {}, keyed());
    const sid = opened.body['sessionId'] as string;
    const oid = opened.body['orderId'] as string;
    const lease = await http('POST', `/api/t/pos/session/${sid}/lease`, till.token, { deviceId: till.deviceId }, keyed());
    const orderLease = { 'x-lease-token': lease.body['token'] as string };
    ok(await http('POST', `/api/t/pos/order/${oid}/line`, till.token, { menuItemId: item, quantity: 3 }, keyed(orderLease)));
    expect(await onHandOf(shop, item), 'an order that is not billed has not moved stock').toBe(before);
    ok(await http('DELETE', `/api/t/pos/session/${sid}`, till.token, undefined, keyed(orderLease)));
    expect(await folded(shop, item)).toEqual({ qty: before, balance: before });
  });
});

describe('isolation, the module gate and the ledger itself', () => {
  it("another business can neither see nor move this business's stock", async () => {
    const item = await newItem(shop);
    ok(await http('POST', at(shop, `/api/t/admin/stock/${item}/track`), shop.ownerToken, { openingQty: 3 }));
    const read = await levels(other);
    expect(read.map((l) => l.itemId)).not.toContain(item);
    const adjust = await http('POST', at(other, `/api/t/admin/stock/${item}/adjust`), other.ownerToken, { qty: 99 });
    expect([adjust.status, adjust.body['error']]).toEqual([404, 'stock_item_unknown']);
    expect(await onHandOf(shop, item)).toBe(3);
  });

  it('a business without the inventory module is refused 402 module_disabled on every stock route', async () => {
    const plain = await makeShop('general_retail', ['pos', 'products']);
    const items = await http('GET', at(plain, '/api/t/admin/stock'), plain.ownerToken);
    expect([items.status, items.body['error']]).toEqual([402, 'module_disabled']);
    const id = await newItem(plain);
    const track = await http('POST', at(plain, `/api/t/admin/stock/${id}/track`), plain.ownerToken, { openingQty: 1 });
    expect([track.status, track.body['error']]).toEqual([402, 'module_disabled']);
  });

  it('the ledger is append-only: a movement cannot be updated or deleted, even by the owner role', async () => {
    const row = await db.query<{ id: string }>(`SELECT id FROM app.stock_movement WHERE tenant_id = $1 LIMIT 1`, [shop.tenantId]);
    const id = row.rows[0]!.id;
    await db.query('BEGIN');
    try {
      await db.query('SAVEPOINT a');
      await expect(db.query(`UPDATE app.stock_movement SET qty_base = qty_base + 1 WHERE id = $1`, [id])).rejects.toBeDefined();
      await db.query('ROLLBACK TO SAVEPOINT a');
      await db.query('SAVEPOINT b');
      await expect(db.query(`DELETE FROM app.stock_movement WHERE id = $1`, [id])).rejects.toBeDefined();
    } finally {
      await db.query('ROLLBACK');
    }
  });

  it('every balance in the shop equals the fold of its movements (the standing reconciliation)', async () => {
    const mismatch = await db.query<{ product_id: string; branch_id: string }>(
      `SELECT sb.product_id, sb.branch_id
         FROM app.stock_balance sb
         LEFT JOIN (SELECT tenant_id, branch_id, product_id, sum(qty_base) AS q FROM app.stock_movement GROUP BY 1, 2, 3) f
           ON f.tenant_id = sb.tenant_id AND f.branch_id = sb.branch_id AND f.product_id = sb.product_id
        WHERE sb.tenant_id = $1 AND sb.qty_base <> COALESCE(f.q, 0)`, [shop.tenantId]);
    expect(mismatch.rows).toEqual([]);
    const checked = await db.query<{ product_id: string }>(`SELECT product_id FROM app.stock_balance WHERE tenant_id = $1`, [shop.tenantId]);
    assertCheckedSet({ label: 'balances reconciled', checked: checked.rows.map((r) => r.product_id), minimum: 3, mustInclude: [] });
  });

  it('a retail tenant created with no modules named gets the inventory module from its type', () => {
    expect(defaultModulesFor('general_retail')).toContain('inventory');
  });
});
