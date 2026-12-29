-- Deleting a customer must also empty what a dock wrote about them (L-113), for the app and for a
-- restore alike, and neither is told to the docks. A dock may make triggers only on its own tables,
-- so it asks for this one here, for a text column of a table that has tenant_id and customer_id.

-- Runs as whoever deletes, so the app's row rules keep it inside its own restaurant.
CREATE FUNCTION app.empty_for_customer() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  EXECUTE format(
    'UPDATE %s SET %I = NULL WHERE tenant_id = $1 AND customer_id = $2 AND %I IS NOT NULL',
    TG_ARGV[0], TG_ARGV[1], TG_ARGV[1])
    USING NEW.tenant_id, NEW.id;
  RETURN NULL;
END $$;

CREATE FUNCTION app.forget_with_customer(target regclass, what name) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  EXECUTE format(
    'CREATE TRIGGER %I AFTER UPDATE OF deleted_at ON public.customers FOR EACH ROW '
    'WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) '
    'EXECUTE FUNCTION app.empty_for_customer(%L, %L)',
    'forget_' || replace(target::text, '.', '_'), target::text, what);
END $$;
