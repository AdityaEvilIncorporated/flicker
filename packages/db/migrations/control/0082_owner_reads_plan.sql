-- An owner sees their own plan (T-065): what it costs, and which days are paid. It is read as the
-- person who signed in, so the role of the features still sees no prices. Who set a price, a payment's
-- reference and the team's notes stay with the team.
GRANT SELECT (tenant_id, id, dock_id, kind, price_paise, created_at) ON tenant_prices TO flicker_auth;
CREATE POLICY auth_plan_reads ON tenant_prices FOR SELECT TO flicker_auth
  USING (tenant_id IN (SELECT m.tenant_id FROM tenant_members m
                        WHERE m.user_id = (SELECT app.user_id())));
GRANT SELECT (tenant_id, id, amount_paise, period_from, period_to, corrects)
  ON tenant_payments TO flicker_auth;
CREATE POLICY auth_plan_reads ON tenant_payments FOR SELECT TO flicker_auth
  USING (tenant_id IN (SELECT m.tenant_id FROM tenant_members m
                        WHERE m.user_id = (SELECT app.user_id())));
