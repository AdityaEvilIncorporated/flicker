-- Prepaid credit (T-121): money that a guest paid ahead. What they have is the sum of these rows and is
-- never stored. Rows are only ever added.
CREATE TABLE dk_rewards_credit (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  member_id uuid NOT NULL,
  -- `sold`: paid ahead. `used`: paid a bill with it. `returned`: that bill became less. `paid_out`: the
  -- guest got money back. `undone`: staff made a mistake, `undoes_id` is the row.
  why text NOT NULL CHECK (why IN ('sold', 'used', 'returned', 'paid_out', 'undone')),
  amount_paise bigint NOT NULL,
  -- How the guest paid it ahead, or got it back.
  method text CHECK (method IN ('cash', 'upi', 'card')),
  -- The bill, and the first of those it corrects. Both empty where no bills are made here.
  bill_id uuid,
  group_id uuid,
  bill_number text CHECK (length(bill_number) BETWEEN 1 AND 30),
  undoes_id uuid,
  -- Null when nobody signed in by PIN did it. The activity log then says who.
  staff_id uuid,
  device_id uuid,
  -- The manager whose PIN allowed it, if whoever did it may not do so alone.
  approved_by uuid,
  moved_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, undoes_id),
  CHECK (CASE why WHEN 'sold' THEN amount_paise > 0 WHEN 'returned' THEN amount_paise > 0
                  WHEN 'undone' THEN amount_paise <> 0 ELSE amount_paise < 0 END),
  CHECK ((why IN ('sold', 'paid_out')) = (method IS NOT NULL)),
  CHECK ((why = 'undone') = (undoes_id IS NOT NULL)),
  CHECK (num_nulls(bill_id, group_id, bill_number) IN (0, 3)),
  CHECK (why <> 'returned' OR bill_id IS NOT NULL),
  FOREIGN KEY (tenant_id, member_id) REFERENCES dk_rewards_members (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, undoes_id) REFERENCES dk_rewards_credit (tenant_id, id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX dk_rewards_credit_member
  ON dk_rewards_credit (tenant_id, member_id, created_at DESC, id DESC);
CREATE INDEX dk_rewards_credit_group ON dk_rewards_credit (tenant_id, group_id)
  WHERE group_id IS NOT NULL;
SELECT app.protect('dk_rewards_credit');
GRANT SELECT, INSERT ON dk_rewards_credit TO flicker_app;
GRANT SELECT ON dk_rewards_credit TO flicker_jobs;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON dk_rewards_credit
  FOR EACH STATEMENT EXECUTE FUNCTION dk_rewards_no_change();
