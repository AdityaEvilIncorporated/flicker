-- Stations and what they make are shared. What is on them is each outlet's own (T-130).
SELECT app.keep_to_outlet('dk_kitchen_orders');
SELECT app.keep_to_outlet('dk_kitchen_tickets');
SELECT app.keep_to_outlet('dk_kitchen_items');
SELECT app.keep_to_outlet('dk_kitchen_slips');
