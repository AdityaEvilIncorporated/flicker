-- Practice orders by QR (T-087). A practice place is one from the start and for ever, and so is an order.
ALTER TABLE dk_qr_places ADD COLUMN practice boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX dk_qr_places_practice ON dk_qr_places (tenant_id) WHERE practice AND active;
ALTER TABLE dk_qr_orders ADD COLUMN practice boolean NOT NULL DEFAULT false;

CREATE FUNCTION dk_qr_keep_practice() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.practice IS DISTINCT FROM OLD.practice THEN
    RAISE EXCEPTION 'The practice mark never changes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dk_qr_places_keep_practice BEFORE UPDATE OF practice ON dk_qr_places
  FOR EACH ROW EXECUTE FUNCTION dk_qr_keep_practice();
CREATE TRIGGER dk_qr_orders_keep_practice BEFORE UPDATE OF practice ON dk_qr_orders
  FOR EACH ROW EXECUTE FUNCTION dk_qr_keep_practice();

-- The places that were given a practice code, so that "Print your QR codes" does not count them. One of
-- the Tables dock is known there, and this dock cannot ask for it while it lists what is left to set up.
CREATE TABLE dk_qr_practice_places (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_qr_practice_places');
GRANT SELECT, INSERT ON dk_qr_practice_places TO flicker_app;
GRANT SELECT ON dk_qr_practice_places TO flicker_jobs;
