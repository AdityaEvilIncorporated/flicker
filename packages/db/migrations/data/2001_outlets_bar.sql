-- Each outlet has its own bar, so two may have a drink of the same name, or both be closed on a dry day
-- (T-130). docks/bar makes the same rules again for each outlet.
DROP INDEX IF EXISTS dk_bar_drinks_name;
DROP INDEX IF EXISTS dk_bar_dry_days_day;
