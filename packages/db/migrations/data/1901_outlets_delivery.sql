-- Two outlets may be there under the same app with the same order number (T-130). docks/delivery makes
-- the same rule again for each outlet.
DROP INDEX IF EXISTS dk_delivery_deliveries_number;
