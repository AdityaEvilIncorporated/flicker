-- Shifts asks for cash in the order in which it was saved (T-125).
CREATE INDEX dk_payments_payments_cash ON dk_payments_payments (tenant_id, created_at, id)
  WHERE method = 'cash';
CREATE INDEX dk_payments_reversals_saved ON dk_payments_reversals (tenant_id, created_at, id);
CREATE INDEX dk_payments_returns_cash ON dk_payments_returns (tenant_id, created_at, id)
  WHERE method = 'cash';
