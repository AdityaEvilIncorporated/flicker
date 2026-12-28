-- Answers to changes between docks are kept long enough for any repeat, and then removed (T-064).
-- The row rule keeps younger ones safe, whatever the server asks for.

CREATE INDEX dock_changes_age ON dock_changes (tenant_id, created_at);
CREATE POLICY only_old_ones ON dock_changes AS RESTRICTIVE FOR DELETE TO flicker_app
  USING (created_at < now() - make_interval(days => 400));
GRANT DELETE ON dock_changes TO flicker_app;
