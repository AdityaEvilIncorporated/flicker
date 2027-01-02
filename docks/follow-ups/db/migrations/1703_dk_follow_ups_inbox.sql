-- The inbox (T-122): staff read what guests wrote on WhatsApp, and answer.

-- Somebody at the restaurant has read it.
ALTER TABLE dk_follow_ups_replies ADD COLUMN seen_at timestamptz;
GRANT UPDATE (seen_at) ON dk_follow_ups_replies TO flicker_app;
CREATE INDEX dk_follow_ups_replies_unseen ON dk_follow_ups_replies (tenant_id, customer_id)
  WHERE seen_at IS NULL;

-- What the restaurant wrote back. It goes within a day after the guest wrote, or WhatsApp refuses it.
CREATE TABLE dk_follow_ups_answers (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  customer_id uuid NOT NULL,
  -- Emptied with the replies, and when the customer is deleted.
  body text CHECK (length(body) BETWEEN 1 AND 1000),
  -- `open`: on its way, and nobody knows yet whether it went.
  state text NOT NULL CHECK (state IN ('open', 'sent', 'failed')),
  -- A code of WhatsApp's for why it failed, or ours. Never its words.
  problem text CHECK (problem ~ '^[a-z0-9_]{1,40}$'),
  provider_id text CHECK (length(provider_id) BETWEEN 1 AND 200),
  staff_id uuid,
  device_id uuid,
  begun_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_follow_ups_answers_customer
  ON dk_follow_ups_answers (tenant_id, customer_id, begun_at DESC);
CREATE INDEX dk_follow_ups_answers_provider ON dk_follow_ups_answers (tenant_id, provider_id)
  WHERE provider_id IS NOT NULL;
CREATE INDEX dk_follow_ups_answers_old ON dk_follow_ups_answers (tenant_id, begun_at)
  WHERE body IS NOT NULL;
SELECT app.protect('dk_follow_ups_answers');
SELECT app.forget_with_customer('dk_follow_ups_answers', 'body');
GRANT SELECT, INSERT ON dk_follow_ups_answers TO flicker_app;
GRANT SELECT ON dk_follow_ups_answers TO flicker_jobs;
GRANT UPDATE (body, state, problem, provider_id) ON dk_follow_ups_answers TO flicker_app;
CREATE FUNCTION dk_follow_ups_keep_answer() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.body IS NOT NULL AND NEW.body IS DISTINCT FROM OLD.body THEN
    RAISE EXCEPTION 'What was answered cannot be changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.state <> 'open' AND (NEW.state, NEW.problem, NEW.provider_id)
       IS DISTINCT FROM (OLD.state, OLD.problem, OLD.provider_id) THEN
    RAISE EXCEPTION 'What became of this answer is known already'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_answer BEFORE UPDATE ON dk_follow_ups_answers
  FOR EACH ROW EXECUTE FUNCTION dk_follow_ups_keep_answer();
CREATE TRIGGER no_change
  BEFORE UPDATE OF tenant_id, id, customer_id, staff_id, device_id, begun_at, created_at
    OR DELETE OR TRUNCATE
  ON dk_follow_ups_answers
  FOR EACH STATEMENT EXECUTE FUNCTION dk_follow_ups_no_change();
