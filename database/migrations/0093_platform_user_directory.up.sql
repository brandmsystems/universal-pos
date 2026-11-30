-- Platform user directory (Phase 2, Super Admin): the profile fields the console keeps for platform staff
-- and the means to end a person's sessions at once.
--
-- employee_code  The person's staff number where the business uses one. Nullable (most staff have none);
--                unique case-insensitively among those that do, so two people never share a number.
-- joined_on      The date they joined, a plain date. Nullable for the same reason.
-- sessions_revoked_at  "Every session issued before this moment is over". The registrar compares a token's
--                issue time with it on every request, and refresh compares the refresh token's, so a
--                revocation takes effect at the next click rather than when a 15-minute token runs out.
--                It records a decision, so it only ever moves forward; the decision itself is in
--                platform_audit_log.
--
-- Mobile number is the existing `phone` column (0055); a second column would only invite two answers.
ALTER TABLE platform.platform_user
  ADD COLUMN employee_code        text,
  ADD COLUMN joined_on            date,
  ADD COLUMN sessions_revoked_at  timestamptz;

ALTER TABLE platform.platform_user
  ADD CONSTRAINT platform_user_employee_code_shape
  CHECK (employee_code IS NULL OR employee_code ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,29}$');

CREATE UNIQUE INDEX platform_user_employee_code_unique
  ON platform.platform_user (lower(employee_code))
  WHERE employee_code IS NOT NULL;
