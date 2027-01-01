-- Messages that go out without staff (T-122). One WhatsApp number writes for every restaurant, and only
-- to guests who wrote to it first. No message is ever here, and no number of a guest.

-- The most messages the server may send for a restaurant in a calendar month of India. 0: none.
ALTER TABLE tenants ADD COLUMN whatsapp_limit integer NOT NULL DEFAULT 0
  CHECK (whatsapp_limit BETWEEN 0 AND 100000);
GRANT UPDATE (whatsapp_limit) ON tenants TO flicker_admin;
CREATE TRIGGER whatsapp_superadmin_only BEFORE UPDATE ON tenants
  FOR EACH ROW WHEN (NEW.whatsapp_limit IS DISTINCT FROM OLD.whatsapp_limit)
  EXECUTE FUNCTION app.superadmin_only();
GRANT SELECT (name, whatsapp_limit) ON tenants TO flicker_jobs;

-- How our number is at WhatsApp. One row. The token is a setting of the server.
CREATE TABLE whatsapp_number (
  one boolean PRIMARY KEY DEFAULT true CHECK (one),
  -- Which one this row is about, in WhatsApp's words. The setting can change, and then it is asked anew.
  number_id text CHECK (number_id ~ '^[0-9]{5,30}$'),
  -- As guests see them. Empty until WhatsApp was asked.
  phone text CHECK (length(phone) BETWEEN 5 AND 30),
  name text CHECK (length(name) BETWEEN 1 AND 200),
  -- Why nothing works now, in a word of ours.
  problem text CHECK (problem ~ '^[a-z0-9_]{1,40}$'),
  -- What WhatsApp decided about each text: {"thank_you": "approved"}.
  texts jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(texts) = 'object'),
  -- When to ask WhatsApp again.
  check_at timestamptz NOT NULL DEFAULT now(),
  -- Nothing goes by itself before this, because WhatsApp refused the last one for this reason.
  paused_until timestamptz,
  paused_for text CHECK (paused_for ~ '^[a-z0-9_]{1,40}$'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((paused_until IS NULL) = (paused_for IS NULL))
);
INSERT INTO whatsapp_number DEFAULT VALUES;
GRANT SELECT ON whatsapp_number TO flicker_jobs, flicker_admin;
GRANT UPDATE (number_id, phone, name, problem, texts, check_at, paused_until, paused_for, updated_at)
  ON whatsapp_number TO flicker_jobs;

-- How many were sent for each restaurant in each month. Counted before a message leaves.
CREATE TABLE whatsapp_counts (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  sent integer NOT NULL CHECK (sent >= 0),
  PRIMARY KEY (tenant_id, month)
);

-- Which restaurants a guest opened a chat with, to know whose an answer is. The guest is only a
-- keyed hash of their number, and the key is not in the database.
CREATE TABLE whatsapp_chats (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  guest text NOT NULL CHECK (guest ~ '^[0-9a-f]{64}$'),
  -- When the guest last chose this restaurant, and when it last wrote to them by itself.
  opened_at timestamptz NOT NULL,
  written_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, guest)
);
CREATE INDEX whatsapp_chats_guest ON whatsapp_chats (guest);

ALTER TABLE whatsapp_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_counts FORCE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_chats FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_rows ON whatsapp_counts
  USING (tenant_id = (SELECT app.tenant_id())) WITH CHECK (tenant_id = (SELECT app.tenant_id()));
CREATE POLICY tenant_rows ON whatsapp_chats
  USING (tenant_id = (SELECT app.tenant_id())) WITH CHECK (tenant_id = (SELECT app.tenant_id()));
-- Only while no restaurant is chosen, and only to read.
CREATE POLICY jobs_find ON whatsapp_chats FOR SELECT TO flicker_jobs
  USING ((SELECT app.tenant_id()) IS NULL);
GRANT SELECT, INSERT, UPDATE ON whatsapp_counts TO flicker_jobs;
GRANT SELECT, INSERT, DELETE, UPDATE (opened_at, written_at) ON whatsapp_chats TO flicker_jobs;

CREATE POLICY admin_reads ON whatsapp_counts FOR SELECT TO flicker_admin
  USING ((SELECT app.is_admin()) AND tenant_id IN (SELECT t.id FROM tenants t));
GRANT SELECT ON whatsapp_counts TO flicker_admin;
