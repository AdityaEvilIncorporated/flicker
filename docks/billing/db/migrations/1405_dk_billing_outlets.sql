-- Each outlet has its own (T-130).
SELECT app.keep_to_outlet('dk_billing_bills');
SELECT app.keep_to_outlet('dk_billing_voids');
SELECT app.keep_to_outlet('dk_billing_refunds');
SELECT app.keep_to_outlet('dk_billing_charge_removals');
SELECT app.keep_to_outlet('dk_billing_splits');
SELECT app.keep_to_outlet('dk_billing_credit_notes');

-- Credit notes that no device numbers get a series for each outlet, so that no number is given out twice.
ALTER TABLE dk_billing_credit_series ADD COLUMN outlet_id uuid;
