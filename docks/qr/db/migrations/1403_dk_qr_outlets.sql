-- Each outlet has its own (T-130).
SELECT app.keep_to_outlet('dk_qr_places');
SELECT app.keep_to_outlet('dk_qr_sittings');
SELECT app.keep_to_outlet('dk_qr_orders');
SELECT app.keep_to_outlet('dk_qr_calls');
SELECT app.keep_to_outlet('dk_qr_order_changes');
SELECT app.keep_to_outlet('dk_qr_disputes');
SELECT app.keep_to_outlet('dk_qr_service');

CREATE UNIQUE INDEX dk_qr_places_practice_here
  ON dk_qr_places (tenant_id, coalesce(outlet_id, tenant_id)) WHERE practice AND active;
