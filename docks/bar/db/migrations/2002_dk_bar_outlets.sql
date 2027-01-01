-- A licence is for one address, and so are its hours, its bottles and its tabs (T-130).
SELECT app.keep_to_outlet('dk_bar_rules');
SELECT app.keep_to_outlet('dk_bar_dry_days');
SELECT app.keep_to_outlet('dk_bar_drinks');
SELECT app.keep_to_outlet('dk_bar_sizes');
SELECT app.keep_to_outlet('dk_bar_tabs');
SELECT app.keep_to_outlet('dk_bar_lines');
SELECT app.keep_to_outlet('dk_bar_bills');
SELECT app.keep_to_outlet('dk_bar_payments');
SELECT app.keep_to_outlet('dk_bar_moves');

-- 2001_outlets_bar.sql took the old rules away.
CREATE UNIQUE INDEX dk_bar_drinks_name
  ON dk_bar_drinks (tenant_id, coalesce(outlet_id, tenant_id), lower(name)) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX dk_bar_dry_days_day
  ON dk_bar_dry_days (tenant_id, coalesce(outlet_id, tenant_id), day) WHERE removed_at IS NULL;
