-- The list and the recipes are shared. What there is, and what was bought, is each outlet's own (T-130).
SELECT app.keep_to_outlet('dk_stock_purchases');
SELECT app.keep_to_outlet('dk_stock_moves');

-- What the other outlets have. That of the first is on the item, as before.
CREATE TABLE dk_stock_amounts (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  amount bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, item_id, outlet_id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES dk_stock_items (tenant_id, id) DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_stock_amounts');
SELECT app.keep_to_outlet('dk_stock_amounts');
GRANT SELECT, INSERT, UPDATE (amount) ON dk_stock_amounts TO flicker_app;
CREATE TRIGGER no_change BEFORE DELETE OR TRUNCATE ON dk_stock_amounts
  FOR EACH STATEMENT EXECUTE FUNCTION dk_stock_no_change();

CREATE OR REPLACE FUNCTION dk_stock_add_up() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.in_count OR NEW.amount = 0 THEN
    RETURN NULL;
  END IF;
  IF NEW.outlet_id IS NULL THEN
    UPDATE public.dk_stock_items SET amount = amount + NEW.amount
      WHERE tenant_id = NEW.tenant_id AND id = NEW.item_id;
  ELSE
    INSERT INTO public.dk_stock_amounts AS a (tenant_id, item_id, outlet_id, amount)
      VALUES (NEW.tenant_id, NEW.item_id, NEW.outlet_id, NEW.amount)
      ON CONFLICT (tenant_id, item_id, outlet_id) DO UPDATE SET amount = a.amount + NEW.amount;
  END IF;
  RETURN NULL;
END $$;
