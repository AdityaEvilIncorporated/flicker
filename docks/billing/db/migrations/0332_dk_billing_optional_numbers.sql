-- A restaurant may have no FSSAI number, and only the length of its own numbers is checked (T-120).
-- Without a GSTIN it still never charges GST. A guest's GSTIN on a bill is checked as before.
ALTER TABLE dk_billing_businesses
  ALTER COLUMN fssai DROP NOT NULL,
  DROP CONSTRAINT dk_billing_businesses_fssai_check,
  DROP CONSTRAINT dk_billing_businesses_gstin_check,
  ADD CONSTRAINT dk_billing_businesses_fssai_check CHECK (fssai ~ '^[0-9]{14}$'),
  ADD CONSTRAINT dk_billing_businesses_gstin_check CHECK (gstin ~ '^[0-9A-Z]{15}$');
