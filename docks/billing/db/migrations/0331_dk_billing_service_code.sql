-- The code of the service on a tax invoice (T-117). Above Rs 5 crore of turnover a year GST wants six
-- digits of it (Notification 78/2020). The owner knows the turnover and chooses. A bill has the code
-- of the settings that it was made with.
ALTER TABLE dk_billing_tax_rules
  ADD COLUMN service_code text NOT NULL DEFAULT '9963' CHECK (service_code IN ('9963', '996331'));
