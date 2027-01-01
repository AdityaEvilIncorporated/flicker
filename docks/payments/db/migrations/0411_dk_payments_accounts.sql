-- What a customer pays later, and what was taken off again (below 0). Who they are is not known here:
-- Accounts (T-129) keeps account of it. No money moved, so this is no payment.
CREATE TABLE dk_payments_accounts (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  bill_id uuid NOT NULL,
  group_id uuid NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise <> 0),
  at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX dk_payments_accounts_group ON dk_payments_accounts (tenant_id, group_id);
SELECT app.protect('dk_payments_accounts');
GRANT SELECT, INSERT, UPDATE (group_id) ON dk_payments_accounts TO flicker_app;
CREATE TRIGGER same_money BEFORE UPDATE ON dk_payments_accounts
  FOR EACH ROW EXECUTE FUNCTION dk_payments_same_money();
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_payments_accounts
  FOR EACH STATEMENT EXECUTE FUNCTION dk_payments_no_change();
