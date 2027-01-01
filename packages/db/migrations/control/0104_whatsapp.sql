-- Messages that go out without staff (T-122). Each restaurant connects its own WhatsApp number, and pays
-- WhatsApp for what it sends. No message, guest or phone of a guest is ever here.

-- The most messages a restaurant may send in a calendar month of India. 0: it cannot send by itself.
ALTER TABLE tenants ADD COLUMN whatsapp_limit integer NOT NULL DEFAULT 0
  CHECK (whatsapp_limit BETWEEN 0 AND 100000);
GRANT UPDATE (whatsapp_limit) ON tenants TO flicker_admin;
CREATE TRIGGER whatsapp_superadmin_only BEFORE UPDATE ON tenants
  FOR EACH ROW WHEN (NEW.whatsapp_limit IS DISTINCT FROM OLD.whatsapp_limit)
  EXECUTE FUNCTION app.superadmin_only();
GRANT SELECT (name, whatsapp_limit) ON tenants TO flicker_jobs;

CREATE TABLE whatsapp_accounts (
  tenant_id uuid PRIMARY KEY REFERENCES tenants (id),
  -- WhatsApp's names for the restaurant's account and its number. What WhatsApp tells us says only the
  -- number, so one number is never at two restaurants.
  business_id text NOT NULL CHECK (business_id ~ '^[0-9]{5,30}$'),
  number_id text NOT NULL UNIQUE CHECK (number_id ~ '^[0-9]{5,30}$'),
  -- As guests see them.
  phone text NOT NULL CHECK (length(phone) BETWEEN 5 AND 30),
  name text CHECK (length(name) BETWEEN 1 AND 200),
  -- Encrypted by the server, each for this restaurant and number only. The key is not in the database.
  token text NOT NULL CHECK (token ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  pin text NOT NULL CHECK (pin ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  -- starting: not everything is set up at WhatsApp yet. failed: that did not work, `problem` says why.
  status text NOT NULL DEFAULT 'starting' CHECK (status IN ('starting', 'ready', 'failed')),
  problem text CHECK (problem ~ '^[a-z0-9_]{1,40}$'),
  -- What WhatsApp decided about each text: {"thank_you": "approved"}.
  texts jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(texts) = 'object'),
  -- When to ask WhatsApp again how the account is.
  check_at timestamptz NOT NULL DEFAULT now(),
  -- Nothing is sent before this, because WhatsApp refused the last one for the reason next to it.
  paused_until timestamptz,
  paused_for text CHECK (paused_for ~ '^[a-z0-9_]{1,40}$'),
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'failed') = (problem IS NOT NULL)),
  CHECK ((paused_until IS NULL) = (paused_for IS NULL))
);
CREATE INDEX whatsapp_accounts_business ON whatsapp_accounts (business_id);

-- How many were sent in each month. Counted before a message leaves.
CREATE TABLE whatsapp_counts (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  sent integer NOT NULL CHECK (sent >= 0),
  PRIMARY KEY (tenant_id, month)
);

ALTER TABLE whatsapp_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_counts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_rows ON whatsapp_accounts
  USING (tenant_id = (SELECT app.tenant_id())) WITH CHECK (tenant_id = (SELECT app.tenant_id()));
CREATE POLICY tenant_rows ON whatsapp_counts
  USING (tenant_id = (SELECT app.tenant_id())) WITH CHECK (tenant_id = (SELECT app.tenant_id()));
-- Whose number a message came to, and who has something to do. Only while no restaurant is chosen,
-- and only to read.
CREATE POLICY jobs_find ON whatsapp_accounts FOR SELECT TO flicker_jobs
  USING ((SELECT app.tenant_id()) IS NULL);
GRANT SELECT, INSERT, UPDATE, DELETE ON whatsapp_accounts TO flicker_jobs;
GRANT SELECT, INSERT, UPDATE ON whatsapp_counts TO flicker_jobs;

-- The team sees how it is, and never the token.
CREATE POLICY admin_reads ON whatsapp_accounts FOR SELECT TO flicker_admin
  USING ((SELECT app.is_admin()) AND tenant_id IN (SELECT t.id FROM tenants t));
CREATE POLICY admin_reads ON whatsapp_counts FOR SELECT TO flicker_admin
  USING ((SELECT app.is_admin()) AND tenant_id IN (SELECT t.id FROM tenants t));
GRANT SELECT (tenant_id, phone, name, status, problem, paused_until, paused_for, connected_at)
  ON whatsapp_accounts TO flicker_admin;
GRANT SELECT ON whatsapp_counts TO flicker_admin;
