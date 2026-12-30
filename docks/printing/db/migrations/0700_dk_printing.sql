-- Printers and print jobs (T-091). A job is one slip. What is on it came from the dock that made the
-- bill or the ticket, and is only ever emptied, never changed. Links are checked at the end of a
-- transaction.

CREATE TABLE dk_printing_printers (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  paper_mm integer NOT NULL CHECK (paper_mm IN (58, 80)),
  -- helper: through the Print Helper, which is not built yet.
  reach text NOT NULL CHECK (reach IN ('system', 'usb', 'bluetooth', 'helper')),
  purpose text NOT NULL CHECK (purpose IN ('bills', 'kitchen', 'both')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Removed. Old jobs still say that they came out of it.
  archived_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX dk_printing_printers_name
  ON dk_printing_printers (tenant_id, outlet_id, lower(btrim(name))) WHERE archived_at IS NULL;
SELECT app.protect('dk_printing_printers');
GRANT SELECT, INSERT, UPDATE ON dk_printing_printers TO flicker_app;
GRANT SELECT ON dk_printing_printers TO flicker_jobs;

-- One row for a restaurant: the code gives it the restaurant's own id. Without it the defaults in the code count.
CREATE TABLE dk_printing_settings (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  bills text NOT NULL CHECK (bills IN ('always', 'ask', 'never')),
  kitchen text NOT NULL CHECK (kitchen IN ('always', 'ask', 'never')),
  footer text CHECK (length(btrim(footer)) BETWEEN 1 AND 300),
  -- A black and white picture. A new one has a new id, so a device knows when to fetch it again.
  logo_id uuid,
  pbm bytea CHECK (length(pbm) <= 12000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (num_nulls(logo_id, pbm) IN (0, 2))
);
SELECT app.protect('dk_printing_settings');
GRANT SELECT, INSERT, UPDATE ON dk_printing_settings TO flicker_app;
GRANT SELECT ON dk_printing_settings TO flicker_jobs;

CREATE TABLE dk_printing_jobs (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('bill', 'kitchen', 'test')),
  -- The bill or the ticket, and its part when it gives several slips.
  thing_id uuid NOT NULL,
  part_id uuid,
  copy boolean NOT NULL,
  practice boolean NOT NULL,
  -- Only this printer. Empty: any at the outlet that is for this kind.
  for_printer_id uuid,
  -- Empty when it was printed without internet, or when the customer was deleted.
  content jsonb,
  customer_id uuid,
  state text NOT NULL
    CHECK (state IN ('asking', 'waiting', 'taken', 'printed', 'failed', 'skipped')),
  -- The device that is at it now.
  try_id uuid,
  -- How often a device took it since a person last asked for it.
  tries integer NOT NULL DEFAULT 0 CHECK (tries >= 0),
  error text CHECK (error ~ '^[a-z][a-z0-9_]{0,59}$'),
  -- A device disappeared with it, or its printer never answered. A later error does not end that.
  may_have_printed boolean NOT NULL DEFAULT false,
  -- Since when it has been waiting to print. Not before the other time, if there is one.
  waiting_since timestamptz NOT NULL,
  not_before timestamptz,
  -- Who asked. Null when nobody signed in by PIN did. The activity log then says who, for a copy.
  staff_id uuid,
  device_id uuid,
  printed_offline boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK ((state = 'taken') = (try_id IS NOT NULL)),
  CHECK ((state IN ('printed', 'skipped')) = (finished_at IS NOT NULL)),
  CHECK (content IS NOT NULL OR state IN ('printed', 'skipped')),
  CHECK (NOT (may_have_printed AND state = 'printed')),
  FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, for_printer_id) REFERENCES dk_printing_printers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
-- Of two devices asking for the same slip, the database lets one through.
CREATE UNIQUE INDEX dk_printing_jobs_thing ON dk_printing_jobs (tenant_id, kind, thing_id, part_id)
  NULLS NOT DISTINCT WHERE NOT copy;
CREATE INDEX dk_printing_jobs_waiting ON dk_printing_jobs (tenant_id, waiting_since, id)
  WHERE state = 'waiting';
CREATE INDEX dk_printing_jobs_taken ON dk_printing_jobs (tenant_id) WHERE state = 'taken';
CREATE INDEX dk_printing_jobs_newest ON dk_printing_jobs (tenant_id, created_at DESC, id DESC);
CREATE INDEX dk_printing_jobs_customer ON dk_printing_jobs (tenant_id, customer_id)
  WHERE customer_id IS NOT NULL;
SELECT app.protect('dk_printing_jobs');
GRANT SELECT, INSERT, DELETE ON dk_printing_jobs TO flicker_app;
GRANT UPDATE (state, try_id, tries, error, may_have_printed, waiting_since, not_before, finished_at,
    content, for_printer_id)
  ON dk_printing_jobs TO flicker_app;
GRANT SELECT ON dk_printing_jobs TO flicker_jobs;

-- What is on a slip never changes. When it is emptied, a job that was not printed is over.
CREATE FUNCTION dk_printing_only_empty() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.content IS NOT DISTINCT FROM OLD.content THEN RETURN NEW; END IF;
  IF NEW.content IS NOT NULL THEN
    RAISE EXCEPTION 'What is on a slip cannot be changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.state NOT IN ('printed', 'skipped') THEN
    NEW.state := 'skipped';
    NEW.try_id := NULL;
    NEW.finished_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER only_empty BEFORE UPDATE ON dk_printing_jobs
  FOR EACH ROW EXECUTE FUNCTION dk_printing_only_empty();
-- Longer than a device may work without internet, so that a slip it printed still finds its job.
CREATE FUNCTION dk_printing_only_old() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.state <> 'taken' AND OLD.created_at < now() - interval '15 days' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'A print job is kept for 15 days' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER only_old BEFORE DELETE ON dk_printing_jobs
  FOR EACH ROW EXECUTE FUNCTION dk_printing_only_old();

-- Deleting a customer empties what their slips say, also after a restore.
SELECT app.forget_with_customer('dk_printing_jobs', 'content');
-- As for customers: what was emptied leaves its old copy in the file until a clean-up.
ALTER TABLE dk_printing_jobs
  SET (autovacuum_vacuum_threshold = 0, autovacuum_vacuum_scale_factor = 0);

-- Each time a device takes a job. The id is made by the device, so that asking again is harmless.
CREATE TABLE dk_printing_tries (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  job_id uuid NOT NULL,
  printer_id uuid,
  staff_id uuid,
  device_id uuid NOT NULL,
  taken_at timestamptz NOT NULL,
  -- Nothing heard by then: the job is given back.
  until timestamptz NOT NULL,
  result text CHECK (result IN ('printed', 'failed', 'given_back')),
  error text CHECK (error ~ '^[a-z][a-z0-9_]{0,59}$'),
  ended_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK ((result IS NULL) = (ended_at IS NULL)),
  FOREIGN KEY (tenant_id, job_id) REFERENCES dk_printing_jobs (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, printer_id) REFERENCES dk_printing_printers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_printing_tries_job ON dk_printing_tries (tenant_id, job_id, taken_at DESC);
SELECT app.protect('dk_printing_tries');
GRANT SELECT, INSERT, DELETE ON dk_printing_tries TO flicker_app;
GRANT UPDATE (until, result, error, ended_at) ON dk_printing_tries TO flicker_app;
GRANT SELECT ON dk_printing_tries TO flicker_jobs;
