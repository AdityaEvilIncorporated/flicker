CREATE TABLE dk_hello_notes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
SELECT app.protect('dk_hello_notes');
GRANT SELECT, INSERT, UPDATE ON dk_hello_notes TO flicker_app;
GRANT SELECT ON dk_hello_notes TO flicker_jobs;
