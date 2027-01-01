-- Reports (T-126) asks for what was done to bills on some days, whenever the bills were made.
CREATE INDEX dk_billing_voids_time ON dk_billing_voids (tenant_id, voided_at);
CREATE INDEX dk_billing_refunds_time ON dk_billing_refunds (tenant_id, refunded_at);
CREATE INDEX dk_billing_charge_removals_time ON dk_billing_charge_removals (tenant_id, removed_at);
