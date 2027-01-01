-- Several outlets (T-130). Until now a restaurant could have only one, so whatever says nothing about
-- its outlet belongs to the first.

ALTER TABLE outlets ADD COLUMN closed_at timestamptz;
CREATE UNIQUE INDEX outlets_name_in_use ON outlets (tenant_id, lower(btrim(name)))
  WHERE closed_at IS NULL;

-- Where the work of this transaction happens, set by packages/db like the restaurant. Empty: all outlets.
CREATE FUNCTION app.outlet_id() RETURNS uuid LANGUAGE sql STABLE
  RETURN nullif(current_setting('app.outlet_id', true), '')::uuid;

-- Whether that is the first outlet.
CREATE FUNCTION app.at_first_outlet() RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  RETURN app.outlet_id() = (SELECT o.id FROM public.outlets o
    WHERE o.tenant_id = app.tenant_id() ORDER BY o.created_at, o.id LIMIT 1);
END $$;
GRANT EXECUTE ON FUNCTION app.outlet_id(), app.at_first_outlet() TO flicker_app, flicker_jobs;

-- For a table whose rows belong to one outlet. New rows take the outlet of the transaction, and a
-- transaction at an outlet can neither see nor change the rows of another. It only narrows the rule that
-- keeps restaurants apart.
CREATE FUNCTION app.keep_to_outlet(target regclass) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  rule text := '(SELECT app.outlet_id()) IS NULL OR outlet_id = (SELECT app.outlet_id())'
    ' OR (outlet_id IS NULL AND (SELECT app.at_first_outlet()))';
BEGIN
  EXECUTE format('ALTER TABLE %s ADD COLUMN IF NOT EXISTS outlet_id uuid', target);
  EXECUTE format('ALTER TABLE %s ALTER COLUMN outlet_id SET DEFAULT app.outlet_id()', target);
  EXECUTE format('CREATE POLICY outlet_rows ON %s AS RESTRICTIVE USING (%s) WITH CHECK (%s)',
    target, rule, rule);
END $$;

-- A person who works at one outlet only. Empty: at all of them.
ALTER TABLE staff ADD COLUMN outlet_id uuid;
ALTER TABLE staff ADD FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id);
ALTER TABLE staff ADD CHECK (outlet_id IS NULL OR role <> 'owner');
GRANT UPDATE (outlet_id) ON staff TO flicker_app;

-- A message between docks goes on at the outlet where it was sent.
ALTER TABLE events ADD COLUMN outlet_id uuid;
ALTER TABLE events ALTER COLUMN outlet_id SET DEFAULT app.outlet_id();
-- So does a visit, at the outlet of the code that was scanned.
ALTER TABLE public_codes ADD COLUMN outlet_id uuid;
ALTER TABLE public_codes ALTER COLUMN outlet_id SET DEFAULT app.outlet_id();

SELECT app.keep_to_outlet('sync_records');
SELECT app.keep_to_outlet('activity_log');

-- Two outlets may each have a table 1. docks/tables makes the same rules again for each outlet.
DROP INDEX IF EXISTS dk_tables_sections_name;
DROP INDEX IF EXISTS dk_tables_tables_name;
