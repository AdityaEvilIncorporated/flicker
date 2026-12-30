-- Tells whether this database was put back from a backup (T-090). A restore makes a new database and
-- fills it, so its number differs from the one written down here. What was saved after the backup is
-- then unknown to the server although it is printed on paper, such as the last bill numbers.
CREATE FUNCTION app.this_database() RETURNS text LANGUAGE sql STABLE
  RETURN (SELECT s.system_identifier::text FROM pg_catalog.pg_control_system() s)
         || '/' || (SELECT d.oid::text FROM pg_catalog.pg_database d
                     WHERE d.datname = pg_catalog.current_database());

-- The answer is part of the function, so a backup carries it along.
DO $$
BEGIN
  EXECUTE format(
    'CREATE FUNCTION app.first_database() RETURNS text LANGUAGE sql IMMUTABLE RETURN %L::text',
    app.this_database());
END $$;

-- True from the first restore on, for ever.
CREATE FUNCTION app.was_restored() RETURNS boolean LANGUAGE sql STABLE
  RETURN app.this_database() <> app.first_database();
GRANT EXECUTE ON FUNCTION app.this_database(), app.first_database(), app.was_restored()
  TO flicker_app;
