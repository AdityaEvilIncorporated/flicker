-- A payment that arrived through the payment service is recorded beside those the team records by
-- hand (T-099). Its entry has the id of the order it paid, so it can only be there once.
ALTER TABLE tenant_payments
  ALTER COLUMN recorded_by DROP NOT NULL,
  DROP CONSTRAINT tenant_payments_reference_check,
  ADD CHECK (reference ~ '^[A-Z0-9-]{4,40}$' OR reference ~ '^pay_[A-Za-z0-9]{6,36}$'),
  -- Nobody recorded it: then it has the id that the service gave.
  ADD CHECK (recorded_by IS NOT NULL OR reference LIKE 'pay\_%');

-- The job adds two kinds of entry: an order that was paid, and what is left of it after a refund.
CREATE POLICY jobs_adds ON tenant_payments FOR INSERT TO flicker_jobs
  WITH CHECK (tenant_id = (SELECT app.tenant_id()) AND (
    (corrects IS NULL AND recorded_by IS NULL AND EXISTS (
      SELECT 1 FROM pay_orders o
       WHERE o.tenant_id = tenant_payments.tenant_id AND o.id = tenant_payments.id AND o.counted
         AND o.payment_id = tenant_payments.reference
         AND o.amount_paise = tenant_payments.amount_paise
         AND o.setup_paise = tenant_payments.setup_paise
         AND o.period_from IS NOT DISTINCT FROM tenant_payments.period_from
         AND o.period_to IS NOT DISTINCT FROM tenant_payments.period_to))
    OR (corrects IS NOT NULL AND EXISTS (
      SELECT 1 FROM pay_refunds r JOIN pay_orders o ON o.tenant_id = r.tenant_id AND o.id = r.order_id
       WHERE r.tenant_id = tenant_payments.tenant_id AND r.id = tenant_payments.id
         AND r.status = 'done' AND r.order_id = tenant_payments.corrects
         AND r.asked_by IS NOT DISTINCT FROM tenant_payments.recorded_by
         AND o.payment_id = tenant_payments.reference
         AND o.amount_paise - r.amount_paise = tenant_payments.amount_paise))));
GRANT INSERT (tenant_id, id, amount_paise, setup_paise, paid_on, reference, period_from, period_to,
              corrects, note, recorded_by) ON tenant_payments TO flicker_jobs;
-- app.one_reference() looks, as whoever inserts, whether a payment is there already.
GRANT SELECT (reference) ON tenant_payments TO flicker_jobs;
