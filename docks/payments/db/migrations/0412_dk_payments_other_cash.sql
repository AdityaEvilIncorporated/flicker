-- Cash that went in or out of a drawer for something that is no bill, such as prepaid credit (T-121).
-- Another dock keeps account of what it was for. It is here only so that Shifts counts it.
CREATE TABLE dk_payments_other_cash (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- Above 0: it came in.
  amount_paise bigint NOT NULL CHECK (amount_paise <> 0),
  staff_id uuid,
  device_id uuid,
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX dk_payments_other_cash_saved ON dk_payments_other_cash (tenant_id, created_at, id);
SELECT app.protect('dk_payments_other_cash');
GRANT SELECT, INSERT ON dk_payments_other_cash TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_payments_other_cash
  FOR EACH STATEMENT EXECUTE FUNCTION dk_payments_no_change();
