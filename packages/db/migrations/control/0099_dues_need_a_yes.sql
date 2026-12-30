-- Nothing is due without the owner's yes (T-077, T-081), so the job that makes unpaid restaurants
-- read-only must see the yeses: when, and to which price. Not who gave them or to what texts. It is
-- not in 0083, because the table comes with 0087.
GRANT SELECT (tenant_id, created_at, price_id) ON tenant_agreements TO flicker_jobs;
CREATE POLICY jobs_reads ON tenant_agreements FOR SELECT TO flicker_jobs
  USING (tenant_id = (SELECT app.tenant_id()));
