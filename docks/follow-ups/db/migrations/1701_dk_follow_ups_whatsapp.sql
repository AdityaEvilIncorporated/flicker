-- Messages that the server sends by itself: what became of each, and what guests answer (T-122).

-- The yes that the guest gave by opening our chat on WhatsApp for this restaurant. Only while that
-- very yes holds can they get a message that no person sends: not after a stop or another number, even
-- if staff save a yes again.
ALTER TABLE dk_follow_ups_guests ADD COLUMN chat_consent_id uuid,
  ADD FOREIGN KEY (tenant_id, chat_consent_id) REFERENCES customer_consents (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED;
GRANT UPDATE (chat_consent_id) ON dk_follow_ups_guests TO flicker_app;
-- Whoever opens it from the restaurant's page is there.
ALTER TABLE dk_follow_ups_visits DROP CONSTRAINT dk_follow_ups_visits_source_check;
ALTER TABLE dk_follow_ups_visits ADD CONSTRAINT dk_follow_ups_visits_source_check
  CHECK (source IN ('rewards', 'punch_card', 'staff', 'whatsapp'));

-- What WhatsApp reported later. Reports can come twice and in any order, so each has its own place.
ALTER TABLE dk_follow_ups_messages
  ADD COLUMN delivered_at timestamptz,
  ADD COLUMN read_at timestamptz,
  ADD COLUMN undelivered_at timestamptz,
  ADD COLUMN undelivered_for text CHECK (undelivered_for ~ '^[a-z0-9_]{1,40}$');
CREATE INDEX dk_follow_ups_messages_provider ON dk_follow_ups_messages (tenant_id, provider_id)
  WHERE provider_id IS NOT NULL;
GRANT UPDATE (delivered_at, read_at, undelivered_at, undelivered_for)
  ON dk_follow_ups_messages TO flicker_app;
-- What was decided stays. Only a report can still be added.
CREATE OR REPLACE FUNCTION dk_follow_ups_keep_decided() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.state <> 'open' AND (NEW.state, NEW.problem, NEW.provider_id, NEW.decided_at)
       IS DISTINCT FROM (OLD.state, OLD.problem, OLD.provider_id, OLD.decided_at) THEN
    RAISE EXCEPTION 'What became of this message is known already'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

-- What guests wrote to this restaurant, in the chat that all restaurants share. The server keeps a
-- message only at the restaurant that it is for. The number is in the base's record of the customer.
CREATE TABLE dk_follow_ups_replies (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- WhatsApp's id. The same one can be told to us many times.
  provider_id text NOT NULL CHECK (length(provider_id) BETWEEN 1 AND 200),
  customer_id uuid NOT NULL,
  -- Which of our messages it answers.
  message_id uuid,
  kind text NOT NULL CHECK (kind IN ('start', 'text', 'button', 'other')),
  -- Emptied after some months, and when the customer is deleted.
  body text CHECK (length(body) BETWEEN 1 AND 4096),
  -- It asked for no more messages.
  is_stop boolean NOT NULL,
  received_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, provider_id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, message_id) REFERENCES dk_follow_ups_messages (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_follow_ups_replies_newest
  ON dk_follow_ups_replies (tenant_id, received_at DESC, id DESC);
CREATE INDEX dk_follow_ups_replies_customer
  ON dk_follow_ups_replies (tenant_id, customer_id, received_at DESC);
CREATE INDEX dk_follow_ups_replies_old ON dk_follow_ups_replies (tenant_id, received_at)
  WHERE body IS NOT NULL;
SELECT app.protect('dk_follow_ups_replies');
SELECT app.forget_with_customer('dk_follow_ups_replies', 'body');
GRANT SELECT, INSERT ON dk_follow_ups_replies TO flicker_app;
GRANT SELECT ON dk_follow_ups_replies TO flicker_jobs;
GRANT UPDATE (body) ON dk_follow_ups_replies TO flicker_app;
-- It can only be emptied.
CREATE FUNCTION dk_follow_ups_only_empty() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.body IS NOT NULL AND NEW.body IS DISTINCT FROM OLD.body THEN
    RAISE EXCEPTION 'What a guest wrote cannot be changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER only_empty BEFORE UPDATE ON dk_follow_ups_replies
  FOR EACH ROW EXECUTE FUNCTION dk_follow_ups_only_empty();
CREATE TRIGGER no_change
  BEFORE UPDATE OF tenant_id, id, provider_id, customer_id, message_id, kind, is_stop, received_at,
    created_at OR DELETE OR TRUNCATE
  ON dk_follow_ups_replies
  FOR EACH STATEMENT EXECUTE FUNCTION dk_follow_ups_no_change();
