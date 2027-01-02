-- The assistant (T-122): the server answers what guests often ask, in words of the restaurant.

-- Each change adds a row, and the newest counts.
CREATE TABLE dk_follow_ups_assistants (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  active boolean NOT NULL,
  -- What guests often ask, and the answers. `api/input.ts` says what is in it.
  topics jsonb NOT NULL CHECK (jsonb_typeof(topics) = 'array'),
  staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX dk_follow_ups_assistants_newest
  ON dk_follow_ups_assistants (tenant_id, created_at DESC, id DESC);
SELECT app.protect('dk_follow_ups_assistants');
GRANT SELECT, INSERT ON dk_follow_ups_assistants TO flicker_app;
GRANT SELECT ON dk_follow_ups_assistants TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_follow_ups_assistants
  FOR EACH STATEMENT EXECUTE FUNCTION dk_follow_ups_no_change();

-- Who answered. Of the assistant's, also about what: `choices`, `menu`, `page`, `person` or a topic.
ALTER TABLE dk_follow_ups_answers
  ADD COLUMN by_whom text NOT NULL DEFAULT 'staff' CHECK (by_whom IN ('staff', 'assistant')),
  ADD COLUMN topic text CHECK (topic ~ '^[a-z0-9-]{1,40}$'),
  ADD CONSTRAINT dk_follow_ups_answers_about CHECK ((by_whom = 'assistant') = (topic IS NOT NULL));
CREATE TRIGGER no_change_by BEFORE UPDATE OF by_whom, topic ON dk_follow_ups_answers
  FOR EACH STATEMENT EXECUTE FUNCTION dk_follow_ups_no_change();
