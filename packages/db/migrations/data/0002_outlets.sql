CREATE TABLE outlets (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('outlets');
GRANT SELECT, INSERT, UPDATE, DELETE ON outlets TO flicker_app;
GRANT SELECT ON outlets TO flicker_jobs;
