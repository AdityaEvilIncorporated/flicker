-- What a restaurant chose for each dock (T-013). One row per dock, holding only what was changed:
-- everything else follows the default in the dock's manifest.

CREATE TABLE dock_settings (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  dock_id text NOT NULL CHECK (dock_id ~ '^[a-z][a-z0-9-]{0,62}$'),
  chosen jsonb NOT NULL DEFAULT '{}'
    CHECK (jsonb_typeof(chosen) = 'object' AND octet_length(chosen::text) <= 32000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, dock_id)
);
SELECT app.protect('dock_settings');
GRANT SELECT, INSERT ON dock_settings TO flicker_app;
GRANT UPDATE (chosen, updated_at) ON dock_settings TO flicker_app;
