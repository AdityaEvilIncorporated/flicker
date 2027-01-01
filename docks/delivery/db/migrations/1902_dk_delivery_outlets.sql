-- Deliveries, riders' cash and what an app paid belong to the outlet that sent the food (T-130).
SELECT app.keep_to_outlet('dk_delivery_deliveries');
SELECT app.keep_to_outlet('dk_delivery_lines');
SELECT app.keep_to_outlet('dk_delivery_steps');
SELECT app.keep_to_outlet('dk_delivery_handovers');
SELECT app.keep_to_outlet('dk_delivery_handed');
SELECT app.keep_to_outlet('dk_delivery_payouts');
SELECT app.keep_to_outlet('dk_delivery_payout_lines');

-- Two outlets may be there under the same app with the same number. 1901_outlets_delivery.sql took the old rule away.
CREATE UNIQUE INDEX dk_delivery_deliveries_number ON dk_delivery_deliveries
  (tenant_id, coalesce(outlet_id, tenant_id), lower(app), app_number) WHERE app IS NOT NULL;
