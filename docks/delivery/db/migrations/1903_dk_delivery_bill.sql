-- What the bills of an order come to, tax and discount included, so that a rider collects that sum.
-- And what the lines on them came to before, because staff can add dishes after the bill.
-- Both are null while there is no bill of this order alone.
ALTER TABLE dk_delivery_deliveries
  ADD COLUMN bill_paise bigint CHECK (bill_paise BETWEEN 0 AND 1000000000000),
  ADD COLUMN billed_lines_paise bigint CHECK (billed_lines_paise BETWEEN 0 AND 1000000000000),
  ADD CHECK ((bill_paise IS NULL) = (billed_lines_paise IS NULL));
GRANT UPDATE (bill_paise, billed_lines_paise) ON dk_delivery_deliveries TO flicker_app;
