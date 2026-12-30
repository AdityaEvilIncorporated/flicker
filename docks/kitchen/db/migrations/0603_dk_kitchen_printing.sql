-- Slips that the Printing dock makes (T-092).

-- Since when Printing has the slip. It prints it, asks first, or says that it failed. Null: nobody
-- prints it, as before.
ALTER TABLE dk_kitchen_slips ADD COLUMN handed_at timestamptz;
-- The older index stays: a dock's migration never takes anything away.
CREATE INDEX dk_kitchen_slips_unhanded ON dk_kitchen_slips (tenant_id, created_at, id)
  WHERE printed_at IS NULL AND handed_at IS NULL;

-- Why a ticket is to be said aloud although it has a slip: the printer cannot write a name on it, or
-- no slip could be made.
ALTER TABLE dk_kitchen_tickets ADD COLUMN slip_problem text
  CHECK (slip_problem IN ('names', 'no_slip'));
ALTER TABLE dk_kitchen_tickets ADD CONSTRAINT dk_kitchen_tickets_slip_problem_told
  CHECK (slip_problem IS NULL OR to_tell);
