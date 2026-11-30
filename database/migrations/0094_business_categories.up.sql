-- Business categories (Phase 2, Super Admin).
--
-- 1. The tenant CHECK learns four more registry keys: gym, pharmacy, electronics, hardware. They are
--    `planned` in the registry, so nothing can select them yet; the CHECK only keeps equal to the
--    registry's keys (a test asserts it). It is a widening: every existing row still satisfies it.
-- 2. `platform.business_category` holds the Super Admin's OVERRIDES of a registry entry. It is not a
--    copy of the registry: the list of types, their words, sections, theme and workflow stay in
--    shared/src/constants/businessTypes.ts. A row can only say
--      enabled          may a NEW business be created (or switched) to this type? (default: yes; a
--                       `planned` type is never selectable, whatever this says)
--      description      the Super Admin's own words, instead of the registry's
--      icon             one key from a fixed list the console draws
--      default_modules  the modules a new business of this type starts with, instead of the registry's
--                       (always includes the till; every key checked against the registry in code)
--    The key is shape-checked, not listed: whether it names a real type is the registry's to say, so an
--    entry the registry later drops is simply never read.
ALTER TABLE platform.tenant DROP CONSTRAINT tenant_business_type_known;
ALTER TABLE platform.tenant
  ADD CONSTRAINT tenant_business_type_known
  CHECK (business_type IN ('restaurant', 'optical', 'clothing', 'supermarket', 'mobile', 'salon',
                           'general_retail', 'gym', 'pharmacy', 'electronics', 'hardware'));

CREATE TABLE platform.business_category (
  business_type                text        PRIMARY KEY
                               CONSTRAINT business_category_key_shape CHECK (business_type ~ '^[a-z][a-z_]{1,30}$'),
  enabled                      boolean     NOT NULL DEFAULT true,
  description                  text        CONSTRAINT business_category_description_length
                               CHECK (description IS NULL OR char_length(description) BETWEEN 1 AND 500),
  icon                         text        CONSTRAINT business_category_icon_shape
                               CHECK (icon IS NULL OR icon ~ '^[a-z][a-z-]{1,30}$'),
  default_modules              text[]      CONSTRAINT business_category_modules_include_till
                               CHECK (default_modules IS NULL OR 'pos' = ANY (default_modules)),
  updated_by_platform_user_id  uuid        REFERENCES platform.platform_user (id) ON DELETE RESTRICT,
  updated_at                   timestamptz NOT NULL DEFAULT now()
);
