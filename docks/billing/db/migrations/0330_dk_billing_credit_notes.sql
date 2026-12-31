-- Credit notes, and bills for guests with a GSTIN (T-096). Like bills, only ever added.

-- A guest who bills it to their business. All three or none. They stay as long as the bill does: tax
-- law wants them on it and kept with it (CGST rule 46, section 36), also when a customer is deleted.
ALTER TABLE dk_billing_bills
  ADD COLUMN buyer_name text CHECK (length(btrim(buyer_name)) BETWEEN 1 AND 200),
  ADD COLUMN buyer_address text CHECK (length(btrim(buyer_address)) BETWEEN 1 AND 400),
  ADD COLUMN buyer_gstin text
    CHECK (buyer_gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  ADD CONSTRAINT dk_billing_bills_buyer CHECK (
    num_nulls(buyer_name, buyer_address, buyer_gstin) IN (0, 3)
    AND (buyer_gstin IS NULL OR regime <> 'unregistered'));

-- What the numbers of credit notes begin with, for each device: `C-` and its letters. The server
-- counts these, because a note is only made here. `0` is for an owner who has no device.
CREATE TABLE dk_billing_credit_series (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  device_id uuid,
  series text NOT NULL CHECK (series ~ '^C-([A-HJ-NP-Z]{1,3}|0)([0-9A-HJKMNP-TV-Z]{3})?$'),
  -- Put back from a backup, the database is another one. It may have forgotten notes that are on
  -- paper, so it never goes on with a series of the one before.
  made_in text NOT NULL DEFAULT app.this_database(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, series),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_billing_credit_series');
GRANT SELECT, INSERT ON dk_billing_credit_series TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_billing_credit_series
  FOR EACH STATEMENT EXECUTE FUNCTION dk_billing_no_change();

-- What a tax invoice became less by, after a refund or without its service charge.
CREATE TABLE dk_billing_credit_notes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  bill_id uuid NOT NULL,
  -- Why there is one: exactly one of these.
  refund_id uuid,
  removal_id uuid,
  series text NOT NULL,
  financial_year text NOT NULL CHECK (financial_year ~ '^[0-9]{4}$'),
  sequence integer NOT NULL CHECK (sequence BETWEEN 1 AND 9999999),
  number text NOT NULL CHECK (length(number) <= 16),
  -- The day in India on which the note was made.
  day date NOT NULL,
  taxable_paise bigint NOT NULL CHECK (taxable_paise >= 0),
  cgst_paise bigint NOT NULL CHECK (cgst_paise >= 0),
  sgst_paise bigint NOT NULL CHECK (sgst_paise >= 0),
  vat_paise bigint NOT NULL CHECK (vat_paise >= 0),
  round_off_paise integer NOT NULL CHECK (round_off_paise BETWEEN -100 AND 100),
  total_paise bigint NOT NULL CHECK (total_paise >= 0),
  issued_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, series, financial_year, sequence),
  UNIQUE (tenant_id, refund_id),
  UNIQUE (tenant_id, removal_id),
  CHECK (num_nulls(refund_id, removal_id) = 1),
  CHECK (number = series || '/' || financial_year || '/'
         || lpad(sequence::text, greatest(length(sequence::text), least(6, 10 - length(series))), '0')),
  CHECK (total_paise = taxable_paise + cgst_paise + sgst_paise + vat_paise + round_off_paise),
  FOREIGN KEY (tenant_id, bill_id) REFERENCES dk_billing_bills (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, refund_id) REFERENCES dk_billing_refunds (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, removal_id) REFERENCES dk_billing_charge_removals (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_billing_credit_notes_bill ON dk_billing_credit_notes (tenant_id, bill_id);
CREATE INDEX dk_billing_credit_notes_day ON dk_billing_credit_notes (tenant_id, day);
SELECT app.protect('dk_billing_credit_notes');
GRANT SELECT, INSERT ON dk_billing_credit_notes TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_billing_credit_notes
  FOR EACH STATEMENT EXECUTE FUNCTION dk_billing_no_change();

-- Which lines of the bill it is about. Their tax is the one on the bill.
CREATE TABLE dk_billing_credit_lines (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  note_id uuid NOT NULL,
  -- As on the bill. 0 is its service charge.
  position integer NOT NULL CHECK (position BETWEEN 0 AND 1000),
  taxable_paise bigint NOT NULL CHECK (taxable_paise >= 0),
  cgst_paise bigint NOT NULL CHECK (cgst_paise >= 0),
  sgst_paise bigint NOT NULL CHECK (sgst_paise >= 0),
  vat_paise bigint NOT NULL CHECK (vat_paise >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, note_id, position),
  CHECK (taxable_paise + cgst_paise + sgst_paise + vat_paise > 0),
  FOREIGN KEY (tenant_id, note_id) REFERENCES dk_billing_credit_notes (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_billing_credit_lines');
GRANT SELECT, INSERT ON dk_billing_credit_lines TO flicker_app;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_billing_credit_lines
  FOR EACH STATEMENT EXECUTE FUNCTION dk_billing_no_change();

-- The app checks these first. They hold also if it ever forgets to. They run at the end of the
-- transaction, when the refund, its note and its lines are all there.

CREATE FUNCTION dk_billing_check_credit() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  -- The row is of one of two tables, so by name.
  this uuid := coalesce((to_jsonb(NEW) ->> 'note_id'), (to_jsonb(NEW) ->> 'id'))::uuid;
  note public.dk_billing_credit_notes;
  bill public.dk_billing_bills;
BEGIN
  SELECT * INTO note FROM public.dk_billing_credit_notes n
   WHERE n.tenant_id = NEW.tenant_id AND n.id = this;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'billing:' || note.tenant_id || ':bill:' || note.bill_id, 0));
  SELECT * INTO bill FROM public.dk_billing_bills b
   WHERE b.tenant_id = note.tenant_id AND b.id = note.bill_id;
  IF bill.regime IS DISTINCT FROM 'regular' THEN
    RAISE EXCEPTION 'Only a tax invoice has credit notes' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.dk_billing_refunds r
     WHERE r.tenant_id = note.tenant_id AND r.id = note.refund_id
       AND r.bill_id = note.bill_id AND r.amount_paise = note.total_paise
    UNION ALL
    SELECT 1 FROM public.dk_billing_charge_removals c
     WHERE c.tenant_id = note.tenant_id AND c.id = note.removal_id
       AND c.bill_id = note.bill_id AND c.amount_paise = note.total_paise
  ) THEN
    RAISE EXCEPTION 'The credit note is not what was given back' USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT (coalesce(sum(l.taxable_paise), 0), coalesce(sum(l.cgst_paise), 0),
              coalesce(sum(l.sgst_paise), 0), coalesce(sum(l.vat_paise), 0))
        FROM public.dk_billing_credit_lines l
       WHERE l.tenant_id = note.tenant_id AND l.note_id = note.id)
     IS DISTINCT FROM (note.taxable_paise::numeric, note.cgst_paise::numeric,
                       note.sgst_paise::numeric, note.vat_paise::numeric) THEN
    RAISE EXCEPTION 'The credit note does not add up' USING ERRCODE = 'check_violation';
  END IF;
  -- All notes of the bill together, line by line and tax by tax.
  IF EXISTS (
    SELECT 1 FROM (
      SELECT l.position, sum(l.taxable_paise) AS taxable, sum(l.cgst_paise) AS cgst,
             sum(l.sgst_paise) AS sgst, sum(l.vat_paise) AS vat
        FROM public.dk_billing_credit_lines l
        JOIN public.dk_billing_credit_notes n ON n.tenant_id = l.tenant_id AND n.id = l.note_id
       WHERE n.tenant_id = note.tenant_id AND n.bill_id = note.bill_id
       GROUP BY l.position
    ) given
    LEFT JOIN (
      SELECT l.position, l.taxable_paise, l.cgst_paise, l.sgst_paise, l.vat_paise
        FROM public.dk_billing_lines l
       WHERE l.tenant_id = note.tenant_id AND l.bill_id = note.bill_id
      UNION ALL
      SELECT 0, bill.service_charge_paise, bill.service_charge_cgst_paise,
             bill.service_charge_sgst_paise, 0
       WHERE bill.service_charge_paise IS NOT NULL
    ) billed USING (position)
    WHERE billed.position IS NULL OR given.taxable > billed.taxable_paise
       OR given.cgst > billed.cgst_paise OR given.sgst > billed.sgst_paise
       OR given.vat > billed.vat_paise
  ) THEN
    RAISE EXCEPTION 'More than the bill' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER check_credit AFTER INSERT ON dk_billing_credit_notes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION dk_billing_check_credit();
CREATE CONSTRAINT TRIGGER check_credit AFTER INSERT ON dk_billing_credit_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION dk_billing_check_credit();

-- Nothing is taken off a tax invoice without a note, unless it had no value.
CREATE FUNCTION dk_billing_check_has_note() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.dk_billing_bills b
              WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.bill_id AND b.regime = 'regular')
     AND NOT EXISTS (SELECT 1 FROM public.dk_billing_credit_notes n
                      WHERE n.tenant_id = NEW.tenant_id AND NEW.id IN (n.refund_id, n.removal_id))
     AND NOT (NEW.amount_paise = 0 AND coalesce((to_jsonb(NEW) ->> 'taxable_paise')::bigint, 0) = 0)
  THEN
    RAISE EXCEPTION 'A credit note is missing' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER check_has_note AFTER INSERT ON dk_billing_refunds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION dk_billing_check_has_note();
CREATE CONSTRAINT TRIGGER check_has_note AFTER INSERT ON dk_billing_charge_removals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION dk_billing_check_has_note();

-- As in 0301, and: only in the month of the bill, and never beside a credit note, which would take
-- the same tax off twice.
CREATE OR REPLACE FUNCTION dk_billing_check_void() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'billing:' || NEW.tenant_id || ':bill:' || NEW.bill_id, 0));
  IF EXISTS (SELECT 1 FROM public.dk_billing_refunds r
              WHERE r.tenant_id = NEW.tenant_id AND r.bill_id = NEW.bill_id) THEN
    RAISE EXCEPTION 'The bill has a refund' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.dk_billing_credit_notes n
              WHERE n.tenant_id = NEW.tenant_id AND n.bill_id = NEW.bill_id) THEN
    RAISE EXCEPTION 'The bill has a credit note' USING ERRCODE = 'check_violation';
  END IF;
  -- One that was void from the start is not voided later.
  IF NEW.kind <> 'duplicate' AND EXISTS (
    SELECT 1 FROM public.dk_billing_bills b
     WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.bill_id
       AND date_trunc('month', b.day::timestamp)
           <> date_trunc('month', NEW.voided_at AT TIME ZONE 'Asia/Kolkata')
  ) THEN
    RAISE EXCEPTION 'The month of the bill is over' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
