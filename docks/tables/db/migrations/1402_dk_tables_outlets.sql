-- Each outlet has its own (T-130).
SELECT app.keep_to_outlet('dk_tables_sections');
SELECT app.keep_to_outlet('dk_tables_tables');
SELECT app.keep_to_outlet('dk_tables_sittings');
SELECT app.keep_to_outlet('dk_tables_issues');
SELECT app.keep_to_outlet('dk_tables_guests');

-- Two outlets may each have a table 1. Taken away by the base's migration 1400.
CREATE UNIQUE INDEX dk_tables_sections_name_here
  ON dk_tables_sections (tenant_id, coalesce(outlet_id, tenant_id), lower(name)) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX dk_tables_tables_name_here
  ON dk_tables_tables (tenant_id, coalesce(outlet_id, tenant_id), lower(name)) WHERE archived_at IS NULL;
