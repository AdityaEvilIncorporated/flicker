-- Turning off ordering in the app (T-083), for one restaurant or for all. It stops only what diners
-- send from their phones. dock_controls stops a whole feature, and the staff's work with it.

-- Since when it is off for this restaurant. Empty: not off here.
ALTER TABLE tenants ADD COLUMN ordering_stopped_at timestamptz;
GRANT UPDATE (ordering_stopped_at) ON tenants TO flicker_admin;
CREATE TRIGGER ordering_superadmin_only BEFORE UPDATE ON tenants
  FOR EACH ROW WHEN (NEW.ordering_stopped_at IS DISTINCT FROM OLD.ordering_stopped_at)
  EXECUTE FUNCTION app.superadmin_only();

-- The same for every restaurant, those that sign up later too. One row, made here and never removed.
CREATE TABLE ordering_control (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  stopped_at timestamptz
);
INSERT INTO ordering_control DEFAULT VALUES;
GRANT SELECT ON ordering_control TO flicker_app, flicker_admin;
GRANT UPDATE (stopped_at) ON ordering_control TO flicker_admin;
CREATE TRIGGER superadmin_only BEFORE UPDATE ON ordering_control
  FOR EACH ROW EXECUTE FUNCTION app.superadmin_only();
