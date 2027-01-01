-- Each outlet has its own (T-130).
SELECT app.keep_to_outlet('dk_payments_bills');
SELECT app.keep_to_outlet('dk_payments_payments');
SELECT app.keep_to_outlet('dk_payments_reversals');
SELECT app.keep_to_outlet('dk_payments_returns');
SELECT app.keep_to_outlet('dk_payments_other_cash');
