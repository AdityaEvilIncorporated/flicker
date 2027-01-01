-- Cash for something that is no bill was typed wrongly (T-129). Like a payment that is taken back, it
-- leaves the drawer where it was counted, also when it is undone at another device.
ALTER TABLE dk_payments_other_cash
  ADD COLUMN undoes_id uuid,
  ADD CONSTRAINT dk_payments_other_cash_undoes
    FOREIGN KEY (tenant_id, undoes_id) REFERENCES dk_payments_other_cash (tenant_id, id),
  ADD CONSTRAINT dk_payments_other_cash_undone_once UNIQUE (tenant_id, undoes_id);
