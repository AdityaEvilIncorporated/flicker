-- Hours, rosters and tips belong to the outlet where somebody worked (T-130).
SELECT app.keep_to_outlet('dk_staff_entries');
SELECT app.keep_to_outlet('dk_staff_changes');
SELECT app.keep_to_outlet('dk_staff_shifts');
SELECT app.keep_to_outlet('dk_staff_tips');
SELECT app.keep_to_outlet('dk_staff_tip_shares');

-- Each outlet shares out its own tips. 1400_outlets.sql took the old rule away.
CREATE UNIQUE INDEX dk_staff_tips_one_a_day
  ON dk_staff_tips (tenant_id, coalesce(outlet_id, tenant_id), day) WHERE replaced_at IS NULL;
