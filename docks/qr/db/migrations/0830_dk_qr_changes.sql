-- What staff want to change on a diner's order, until the diner has said yes or no (D08 / T-046).

CREATE TABLE dk_qr_order_changes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  -- edit: the whole new list, for an order that is not accepted yet. add: dishes to add to one that is.
  kind text NOT NULL CHECK (kind IN ('edit', 'add')),
  status text NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'agreed', 'confirmed_at_table', 'declined', 'withdrawn', 'closed')),
  lines jsonb NOT NULL,
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 300),
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 120),
  -- Of the whole order after an edit, of the added dishes after an add.
  total_paise bigint NOT NULL CHECK (total_paise >= 0 AND total_paise <= 1000000000000),
  proposed_by_kind text NOT NULL CHECK (proposed_by_kind IN ('staff', 'owner')),
  proposed_by_staff_id uuid,
  proposed_at timestamptz NOT NULL DEFAULT now(),
  decided_by_kind text CHECK (decided_by_kind IS NULL OR decided_by_kind IN ('diner', 'staff', 'owner', 'system')),
  decided_by_id uuid,
  decided_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES dk_qr_orders (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((status = 'waiting') = (decided_at IS NULL)),
  CHECK ((decided_at IS NULL) = (decided_by_kind IS NULL))
);
-- The diner is asked one thing at a time.
CREATE UNIQUE INDEX dk_qr_order_changes_one_waiting_idx
  ON dk_qr_order_changes (tenant_id, order_id)
  WHERE status = 'waiting';
CREATE INDEX dk_qr_order_changes_order_idx
  ON dk_qr_order_changes (tenant_id, order_id, proposed_at, id);
CREATE INDEX dk_qr_order_changes_decided_idx
  ON dk_qr_order_changes (tenant_id, decided_at)
  WHERE decided_at IS NOT NULL;
SELECT app.protect('dk_qr_order_changes');
GRANT SELECT, INSERT, UPDATE ON dk_qr_order_changes TO flicker_app;

-- "I didn't order this". It tells staff, and changes nothing on the order.
CREATE TABLE dk_qr_disputes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  -- May be a line that only the Orders dock has, so nothing of this dock is linked.
  line_id uuid NOT NULL,
  line_name text NOT NULL CHECK (length(btrim(line_name)) BETWEEN 1 AND 120),
  opened_by_visit_id uuid NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  closed_by_staff_id uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES dk_qr_orders (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX dk_qr_disputes_one_open_idx
  ON dk_qr_disputes (tenant_id, order_id, line_id)
  WHERE closed_at IS NULL;
CREATE INDEX dk_qr_disputes_order_idx
  ON dk_qr_disputes (tenant_id, order_id, opened_at, id);
SELECT app.protect('dk_qr_disputes');
GRANT SELECT, INSERT, UPDATE ON dk_qr_disputes TO flicker_app;

ALTER TABLE dk_qr_order_history DROP CONSTRAINT dk_qr_order_history_action_check;
ALTER TABLE dk_qr_order_history ADD CONSTRAINT dk_qr_order_history_action_check CHECK (action IN (
  'sent', 'sent_offline', 'edited', 'accepted', 'auto_accepted', 'rejected', 'withdrawn', 'stage_changed',
  'marked_paid', 'seated', 'sitting_merged',
  'change_proposed', 'change_agreed', 'change_declined', 'change_confirmed', 'change_withdrawn',
  'disputed', 'dispute_closed'));
