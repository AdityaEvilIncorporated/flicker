-- The restaurant's own look on the pages diners see (T-078). The app keeps one row a restaurant, with id = tenant_id.

CREATE TABLE dk_menu_look (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  theme text NOT NULL CHECK (theme IN ('plain', 'warm', 'dark')),
  show_photos boolean NOT NULL,
  logo_id uuid,
  cover_id uuid,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, logo_id) REFERENCES dk_menu_photos (tenant_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, cover_id) REFERENCES dk_menu_photos (tenant_id, id) DEFERRABLE INITIALLY DEFERRED
);
SELECT app.protect('dk_menu_look');
GRANT SELECT, INSERT, UPDATE ON dk_menu_look TO flicker_app;
GRANT SELECT ON dk_menu_look TO flicker_jobs;
