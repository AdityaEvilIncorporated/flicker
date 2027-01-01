-- What guests say they paid by UPI from their own phone (D04.06). It is no payment and in no sum of
-- money: a bill is settled only by the payment that staff record once the money is there. Nothing is
-- deleted, so that it can be seen afterwards who said what.
CREATE TABLE dk_payments_claims (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  bill_id uuid NOT NULL,
  -- The row in dk_payments_bills, as for payments.
  group_id uuid NOT NULL,
  -- The phone, and where it was.
  visit_id uuid NOT NULL,
  place_name text NOT NULL CHECK (length(place_name) BETWEEN 1 AND 120),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  share_index integer CHECK (share_index BETWEEN 0 AND 499),
  -- When the guest went to their UPI app, and when they said that they had paid.
  started_at timestamptz NOT NULL,
  said_at timestamptz,
  closed_at timestamptz,
  -- confirmed: staff saw the money. counted: it is in another payment already. not_arrived: staff do
  -- not see it. stopped: the guest went back without paying.
  outcome text CHECK (outcome IN ('confirmed', 'counted', 'not_arrived', 'stopped')),
  payment_id uuid,
  staff_id uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES dk_payments_payments (tenant_id, id),
  -- One payment answers one guest.
  UNIQUE (tenant_id, payment_id),
  CHECK ((closed_at IS NULL) = (outcome IS NULL)),
  CHECK ((payment_id IS NOT NULL) = (outcome IS NOT DISTINCT FROM 'confirmed'))
);
CREATE INDEX dk_payments_claims_group ON dk_payments_claims (tenant_id, group_id);
CREATE INDEX dk_payments_claims_open ON dk_payments_claims (tenant_id, said_at)
  WHERE closed_at IS NULL AND said_at IS NOT NULL;
SELECT app.protect('dk_payments_claims');
SELECT app.keep_to_outlet('dk_payments_claims');
-- How much, which bill and whose phone never change.
GRANT SELECT, INSERT, UPDATE (group_id, said_at, closed_at, outcome, payment_id, staff_id)
  ON dk_payments_claims TO flicker_app;
