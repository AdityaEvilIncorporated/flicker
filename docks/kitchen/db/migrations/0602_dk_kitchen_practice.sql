-- A practice order (T-065), made while setting up. Its tickets have number 0, so that real ones count
-- on as if it were not there.
ALTER TABLE dk_kitchen_orders ADD COLUMN practice boolean NOT NULL DEFAULT false;
ALTER TABLE dk_kitchen_tickets DROP CONSTRAINT dk_kitchen_tickets_number_check;
ALTER TABLE dk_kitchen_tickets ADD CONSTRAINT dk_kitchen_tickets_number_check CHECK (number >= 0);
