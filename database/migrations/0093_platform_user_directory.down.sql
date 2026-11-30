-- Drops the directory profile fields and the revocation timestamp. Neither is a record of a business event:
-- the revocations themselves, and every user change, stay in platform_audit_log.
DROP INDEX platform.platform_user_employee_code_unique;
ALTER TABLE platform.platform_user DROP CONSTRAINT platform_user_employee_code_shape;
ALTER TABLE platform.platform_user
  DROP COLUMN sessions_revoked_at,
  DROP COLUMN joined_on,
  DROP COLUMN employee_code;
