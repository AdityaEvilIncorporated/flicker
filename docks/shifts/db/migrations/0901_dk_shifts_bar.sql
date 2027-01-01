-- Cash for alcohol is in the same drawer, but Bar keeps it and not Payments. Each is read up to a mark of
-- its own, because what one of them saved late would be missed behind the other's mark.
-- Empty until Bar was read for the first time: then it is read from counting_since.
ALTER TABLE dk_shifts_accounts ADD COLUMN bar_read_until timestamptz;
