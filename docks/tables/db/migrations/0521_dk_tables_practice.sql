-- Practice tables (T-087): for trying out seating, moving and freeing. The keys below carry the mark, so
-- a practice party can never have a real table, and real guests never a practice one.
ALTER TABLE dk_tables_tables ADD COLUMN practice boolean NOT NULL DEFAULT false;
ALTER TABLE dk_tables_tables ADD CHECK (NOT practice OR (section_id IS NULL AND plan_x IS NULL));
ALTER TABLE dk_tables_tables ADD CONSTRAINT dk_tables_tables_practice
  UNIQUE (tenant_id, id, practice);
ALTER TABLE dk_tables_sittings ADD COLUMN practice boolean NOT NULL DEFAULT false;
ALTER TABLE dk_tables_sittings ADD CONSTRAINT dk_tables_sittings_practice
  UNIQUE (tenant_id, id, practice);
ALTER TABLE dk_tables_places ADD COLUMN practice boolean NOT NULL DEFAULT false;
ALTER TABLE dk_tables_places ADD CONSTRAINT dk_tables_places_table_practice
  FOREIGN KEY (tenant_id, table_id, practice)
  REFERENCES dk_tables_tables (tenant_id, id, practice) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE dk_tables_places ADD CONSTRAINT dk_tables_places_sitting_practice
  FOREIGN KEY (tenant_id, sitting_id, practice)
  REFERENCES dk_tables_sittings (tenant_id, id, practice) DEFERRABLE INITIALLY DEFERRED;
