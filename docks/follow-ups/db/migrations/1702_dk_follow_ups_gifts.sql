-- Gifts with the messages, and an offer to many guests (T-122). Rewards makes and keeps the code of each
-- gift. Here is what the restaurant promises, and what each message said.

-- What comes with the message. Empty: nothing. `api/input.ts` says what is in it.
ALTER TABLE dk_follow_ups_templates
  ADD COLUMN gift jsonb CHECK (jsonb_typeof(gift) = 'object');

-- An offer that a manager sends. Who gets it is decided at that moment and is in the next table.
CREATE TABLE dk_follow_ups_offers (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  audience text NOT NULL CHECK (audience IN ('all', 'regulars', 'away')),
  gift jsonb NOT NULL CHECK (jsonb_typeof(gift) = 'object'),
  staff_id uuid,
  begun_at timestamptz NOT NULL,
  -- Nobody else gets it from then on. What went stays valid.
  stopped_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CHECK (stopped_at >= begun_at)
);
CREATE INDEX dk_follow_ups_offers_newest ON dk_follow_ups_offers (tenant_id, begun_at DESC, id DESC);
SELECT app.protect('dk_follow_ups_offers');
GRANT SELECT, INSERT ON dk_follow_ups_offers TO flicker_app;
GRANT SELECT ON dk_follow_ups_offers TO flicker_jobs;
GRANT UPDATE (stopped_at) ON dk_follow_ups_offers TO flicker_app;
CREATE TRIGGER no_change
  BEFORE UPDATE OF tenant_id, id, audience, gift, staff_id, begun_at, created_at OR DELETE OR TRUNCATE
  ON dk_follow_ups_offers
  FOR EACH STATEMENT EXECUTE FUNCTION dk_follow_ups_no_change();

CREATE TABLE dk_follow_ups_offer_guests (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  offer_id uuid NOT NULL,
  guest_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, offer_id, guest_id),
  FOREIGN KEY (tenant_id, offer_id) REFERENCES dk_follow_ups_offers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, guest_id) REFERENCES dk_follow_ups_guests (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_follow_ups_offer_guests_guest ON dk_follow_ups_offer_guests (tenant_id, guest_id);
SELECT app.protect('dk_follow_ups_offer_guests');
GRANT SELECT, INSERT ON dk_follow_ups_offer_guests TO flicker_app;
GRANT SELECT ON dk_follow_ups_offer_guests TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_follow_ups_offer_guests
  FOR EACH STATEMENT EXECUTE FUNCTION dk_follow_ups_no_change();

-- A message can now be an offer's. It has no template then, and `about` is the offer.
ALTER TABLE dk_follow_ups_messages
  DROP CONSTRAINT dk_follow_ups_messages_kind_check,
  DROP CONSTRAINT dk_follow_ups_messages_about_check,
  ALTER COLUMN template_id DROP NOT NULL,
  ADD COLUMN offer_id uuid,
  -- What the message promised: the words, the code and the last day.
  ADD COLUMN gift jsonb CHECK (jsonb_typeof(gift) = 'object'),
  ADD CONSTRAINT dk_follow_ups_messages_kind_check
    CHECK (kind IN ('thank_you', 'win_back', 'birthday', 'offer')),
  ADD CONSTRAINT dk_follow_ups_messages_about_check
    CHECK (CASE kind WHEN 'offer' THEN about = offer_id::text
                     ELSE about ~ '^[0-9]{4}(-[0-9]{2}-[0-9]{2})?$' END),
  ADD CONSTRAINT dk_follow_ups_messages_from
    CHECK ((kind = 'offer') = (offer_id IS NOT NULL) AND (kind = 'offer') = (template_id IS NULL)),
  ADD FOREIGN KEY (tenant_id, offer_id) REFERENCES dk_follow_ups_offers (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX dk_follow_ups_messages_offer ON dk_follow_ups_messages (tenant_id, offer_id)
  WHERE offer_id IS NOT NULL;
