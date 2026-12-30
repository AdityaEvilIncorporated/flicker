-- An owner sees their own plan (T-065): what it costs, and which days are paid. Who set a price, a
-- payment's reference and the team's notes stay with the team.
GRANT SELECT (tenant_id, id, dock_id, kind, price_paise, trial_ends_at, created_at)
  ON tenant_prices TO flicker_app;
CREATE POLICY owner_reads ON tenant_prices FOR SELECT TO flicker_app
  USING (tenant_id = (SELECT app.tenant_id()));
GRANT SELECT (tenant_id, id, amount_paise, period_from, period_to, corrects)
  ON tenant_payments TO flicker_app;
CREATE POLICY owner_reads ON tenant_payments FOR SELECT TO flicker_app
  USING (tenant_id = (SELECT app.tenant_id()));
