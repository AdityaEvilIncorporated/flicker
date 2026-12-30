-- A payment can be for the setup cost, for a time, or for both (T-098).
ALTER TABLE tenant_payments
  -- The part of the amount that is for the setup cost.
  ADD COLUMN setup_paise bigint NOT NULL DEFAULT 0,
  ALTER COLUMN period_from DROP NOT NULL,
  ALTER COLUMN period_to DROP NOT NULL,
  ADD CHECK (setup_paise BETWEEN 0 AND amount_paise),
  ADD CHECK ((period_from IS NULL) = (period_to IS NULL)),
  -- Without days it is for the setup cost alone.
  ADD CHECK (period_from IS NOT NULL OR setup_paise = amount_paise);
GRANT SELECT (setup_paise) ON tenant_payments TO flicker_auth, flicker_jobs;
