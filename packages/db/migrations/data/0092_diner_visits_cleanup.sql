-- Retention clean-up and daily count indexes for diner visits (T-062).
-- Only flicker_jobs deletes old ended/expired visits, one restaurant at a time under forced row
-- rules. Docks must never declare a foreign key referencing diner_visits: copy what an order needs
-- (such as place_id) when saving the order.

CREATE INDEX diner_visits_ended_at ON diner_visits (tenant_id, ended_at)
  WHERE ended_at IS NOT NULL;
CREATE INDEX diner_visits_expires_at ON diner_visits (tenant_id, expires_at)
  WHERE ended_at IS NULL;
CREATE INDEX diner_visits_code_started ON diner_visits (tenant_id, code_id, started_at);
CREATE INDEX diner_visits_tenant_started ON diner_visits (tenant_id, started_at);

GRANT SELECT, DELETE ON diner_visits TO flicker_jobs;
