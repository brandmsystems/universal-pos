-- Phase 3a: one product and inventory foundation.
--
-- The sellable thing stays app.menu_item (a dish, a product, soon a service). What is new is
-- that an item can be TRACKED: it then owns a stock item (app.product, the ledger's key since
-- 0031) and every quantity of it moves through the append-only app.stock_movement of 0033.
-- Nothing in the ledger, the balances, the suppliers or the purchase orders is rebuilt.
-- (Those tables were left in place when their screens were retired in 0064; they hold no rows.)

CREATE TABLE app.brand (
  id          uuid        PRIMARY KEY,
  tenant_id   uuid        NOT NULL REFERENCES platform.tenant (id) ON DELETE RESTRICT,
  name        text        NOT NULL CONSTRAINT brand_name_length CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  status      text        NOT NULL DEFAULT 'active' CONSTRAINT brand_status_known CHECK (status IN ('active', 'archived')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_tenant_id_key UNIQUE (tenant_id, id)
);

-- A brand that was archived must not block creating it again (partial, on the live rows only).
CREATE UNIQUE INDEX brand_name_active_unique ON app.brand (tenant_id, lower(btrim(name))) WHERE status = 'active';

CREATE TRIGGER brand_set_updated_at BEFORE UPDATE ON app.brand
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE app.brand ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.brand
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

ALTER TABLE app.menu_item
  ADD COLUMN sku                 text
    CONSTRAINT menu_item_sku_length CHECK (sku IS NULL OR char_length(sku) BETWEEN 1 AND 64),
  ADD COLUMN brand_id            uuid,
  -- What the business pays for one unit: the default cost of a receipt and the figure a margin is
  -- read against. Money, integer minor units. Not the price: an order line snapshots that.
  ADD COLUMN purchase_price_minor bigint
    CONSTRAINT menu_item_purchase_price_range CHECK (purchase_price_minor IS NULL OR purchase_price_minor >= 0),
  -- At or below this many units the item is low. NULL means no alert (absence of an alert, not
  -- zero: an item with a level of 0 is low only when it is sold out).
  ADD COLUMN reorder_level       bigint
    CONSTRAINT menu_item_reorder_level_range CHECK (reorder_level IS NULL OR reorder_level >= 0),
  ADD COLUMN track_stock         boolean NOT NULL DEFAULT false,
  ADD COLUMN stock_product_id    uuid,
  ADD CONSTRAINT menu_item_brand_fk
    FOREIGN KEY (tenant_id, brand_id) REFERENCES app.brand (tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT menu_item_stock_product_fk
    FOREIGN KEY (tenant_id, stock_product_id) REFERENCES app.product (tenant_id, id) ON DELETE RESTRICT,
  -- A positive flag and its link agree: tracked exactly when there is a stock item.
  ADD CONSTRAINT menu_item_stock_link_consistent CHECK (track_stock = (stock_product_id IS NOT NULL)),
  -- A combo is a money-less parent of its components; it has no stock of its own.
  ADD CONSTRAINT menu_item_combo_not_tracked CHECK (NOT (track_stock AND kind = 'combo'));

-- A stock item belongs to one menu item, and an SKU names one live item.
CREATE UNIQUE INDEX menu_item_stock_product_unique ON app.menu_item (tenant_id, stock_product_id)
  WHERE stock_product_id IS NOT NULL;
CREATE UNIQUE INDEX menu_item_sku_active_unique ON app.menu_item (tenant_id, lower(sku))
  WHERE sku IS NOT NULL AND status = 'active';
CREATE INDEX menu_item_by_brand_idx ON app.menu_item (tenant_id, brand_id) WHERE brand_id IS NOT NULL;
