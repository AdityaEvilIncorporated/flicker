-- The waitlist and reservations (T-054). One row per party that is expected or waiting. Who they are
-- is in the base's customer record, by id only, so that deleting a customer removes their name here too.

CREATE TABLE dk_tables_guests (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  guests integer NOT NULL CHECK (guests BETWEEN 1 AND 999),
  note text CHECK (length(btrim(note)) BETWEEN 1 AND 200),
  -- When a reservation is for. Null for a party that walked in.
  booked_for timestamptz,
  -- When they got here. They are waiting from then until there is an outcome.
  arrived_at timestamptz,
  -- Tables kept in mind for a reservation. A wish, not a claim: nothing stops others sitting there.
  table_ids uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(table_ids) <= 50),
  outcome text CHECK (outcome IN ('seated', 'left', 'no_show', 'cancelled')),
  sitting_id uuid,
  ended_at timestamptz,
  ended_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (booked_for IS NOT NULL OR arrived_at IS NOT NULL),
  CHECK ((outcome IS NULL) = (ended_at IS NULL)),
  CHECK ((outcome IS NOT DISTINCT FROM 'seated') = (sitting_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, sitting_id) REFERENCES dk_tables_sittings (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_tables_guests_waiting ON dk_tables_guests (tenant_id, arrived_at)
  WHERE outcome IS NULL AND arrived_at IS NOT NULL;
CREATE INDEX dk_tables_guests_booked ON dk_tables_guests (tenant_id, booked_for)
  WHERE booked_for IS NOT NULL;
SELECT app.protect('dk_tables_guests');
GRANT SELECT, INSERT, UPDATE ON dk_tables_guests TO flicker_app;
GRANT SELECT ON dk_tables_guests TO flicker_jobs;

-- Deleting a customer empties what staff wrote about them here (L-113). A trigger, because a restore
-- deletes them again with its own statement, and Tables is not told of either. It runs as whoever
-- deletes, so the app stays inside its own restaurant.
CREATE FUNCTION dk_tables_forget_guest() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.dk_tables_guests SET note = NULL
   WHERE tenant_id = NEW.tenant_id AND customer_id = NEW.id AND note IS NOT NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER dk_tables_forget_guest AFTER UPDATE OF deleted_at ON customers
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION dk_tables_forget_guest();
CREATE INDEX dk_tables_guests_customer ON dk_tables_guests (tenant_id, customer_id);
-- As for customers: an emptied note leaves its old copy in the file until a clean-up.
ALTER TABLE dk_tables_guests SET (autovacuum_vacuum_threshold = 0, autovacuum_vacuum_scale_factor = 0);
