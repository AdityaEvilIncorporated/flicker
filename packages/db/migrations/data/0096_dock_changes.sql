-- Changes one dock asked another to make (T-031), with the first answer, so that asking again has no
-- second effect. A row is saved together with the change it is about. A refused change leaves none.

CREATE TABLE dock_changes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- The dock that made the change.
  dock_id text NOT NULL CHECK (dock_id ~ '^[a-z][a-z0-9-]{0,62}$'),
  -- From the dock that asked. One id stands for one change in this dock, whichever call it was.
  change_id uuid NOT NULL,
  -- SHA-256 of the call and what was asked, to tell a repeat from another change with the same id.
  request text NOT NULL CHECK (request ~ '^[0-9a-f]{64}$'),
  -- Empty only while the change is being made.
  answer jsonb CHECK (jsonb_typeof(answer) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, dock_id, change_id)
);
SELECT app.protect('dock_changes');
GRANT SELECT, INSERT ON dock_changes TO flicker_app;
GRANT UPDATE (answer) ON dock_changes TO flicker_app;
