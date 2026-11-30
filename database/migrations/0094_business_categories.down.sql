-- Drops the overrides (configuration: the registry still defines every type, so a business type reads
-- exactly as the registry says after this) and narrows the tenant CHECK back to the seven keys that
-- existed. The four added keys are `planned` and could not be selected, so no tenant can hold one; if one
-- somehow does, the narrower CHECK refuses and the rollback stops, which is the correct outcome.
DROP TABLE platform.business_category;
ALTER TABLE platform.tenant DROP CONSTRAINT tenant_business_type_known;
ALTER TABLE platform.tenant
  ADD CONSTRAINT tenant_business_type_known
  CHECK (business_type IN ('restaurant', 'optical', 'clothing', 'supermarket', 'mobile', 'salon', 'general_retail'));
