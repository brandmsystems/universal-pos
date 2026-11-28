-- Drops configuration: brands, SKUs, costs, reorder levels and which item is tracked. The stock
-- ledger (app.stock_movement) and its balances record what happened and are untouched; a stock
-- item (app.product) simply loses its link to a menu item.
DROP INDEX app.menu_item_by_brand_idx;
DROP INDEX app.menu_item_sku_active_unique;
DROP INDEX app.menu_item_stock_product_unique;
ALTER TABLE app.menu_item
  DROP CONSTRAINT menu_item_combo_not_tracked,
  DROP CONSTRAINT menu_item_stock_link_consistent,
  DROP CONSTRAINT menu_item_stock_product_fk,
  DROP CONSTRAINT menu_item_brand_fk,
  DROP COLUMN stock_product_id,
  DROP COLUMN track_stock,
  DROP COLUMN reorder_level,
  DROP COLUMN purchase_price_minor,
  DROP COLUMN brand_id,
  DROP COLUMN sku;
DROP TABLE app.brand;
