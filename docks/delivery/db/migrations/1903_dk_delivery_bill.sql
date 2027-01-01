-- What the bills of an order come to, tax and discount included, so that a rider collects that sum.
-- Null while there is no bill of this order alone.
ALTER TABLE dk_delivery_deliveries
  ADD COLUMN bill_paise bigint CHECK (bill_paise BETWEEN 0 AND 1000000000000);
GRANT UPDATE (bill_paise) ON dk_delivery_deliveries TO flicker_app;
