/** Plain words for why the server saved nothing, or holds what a device sent. */

/** With internet: said beside the button. */
export const REFUSALS: Readonly<Record<string, string>> = {
  already_billed: 'This was already billed. Look under Today.',
  already_void: 'This bill is already void.',
  amount_wrong: 'The discount is more than the bill.',
  bill_too_long: 'Too many items for one bill. Bill some of them first.',
  bill_void: 'This bill is void, so nothing can change on it.',
  buyer_needs_gst: 'Without GST registration a bill cannot be for a business with a GSTIN.',
  different_tables: 'These orders are from different tables. Bill them one by one.',
  has_refunds: 'This bill has a refund, so it cannot be voided, corrected or made smaller.',
  has_credit_note:
    'This bill has a credit note, so it cannot be voided or corrected. Refund what is left.',
  id_used: 'This was already saved. Look under Today.',
  legal_details_needed: 'Bills need the legal details of the restaurant. Ask the owner.',
  lines_do_not_match: 'Every item needs somebody who had it.',
  month_over:
    'This bill is from an earlier month, so it cannot be voided or corrected. Refund it instead.',
  more_than_bill: 'That is more than is left on the bill.',
  more_than_line: 'That is more than is left on this item.',
  needs_approval: 'A manager has to allow this. Enter the PIN again.',
  no_credit_note: 'Without GST registration a refund is for the whole bill, not for one item.',
  no_numbers_left: 'This device has no bill numbers left. Go back and try again.',
  no_service_charge: 'There is no service charge to add or take off.',
  not_found: 'This bill is no longer there.',
  nothing_to_bill: 'There is nothing to bill.',
  number_taken: 'That number was just used. Try again.',
  offer_changed:
    'The offer was changed or chosen too long ago, so it was taken off. Choose it again.',
  offer_ended: 'The offer has ended or was used already, so it was taken off.',
  offer_off: 'Offers are not available now, so it was taken off.',
  order_cancelled: 'The order was cancelled, so there is nothing to bill.',
  order_held: 'The order is still held. Send it first.',
  order_not_found: 'The order is no longer there.',
  orders_not_available: 'Orders is switched off, so its orders cannot be billed.',
  practice_order: 'A practice order gets no bill.',
  read_only:
    'Billing is read-only. Only orders from before can be billed, and a finished bill gets no new discount or service charge.',
  refund_without_note:
    'An earlier refund on this bill has no credit note, so it cannot be refunded here. Ask us.',
  tax_not_set: 'The owner or a manager has to set the tax first.',
  tax_type_mismatch: 'The GST type does not fit the GSTIN. Ask the owner to check Bills and tax.',
  total_changed: 'The amount changed. Check the new total, then try again.',
  wrong_series: 'This device needs a new bill number. Try again.',
  wrong_time: 'Check the date and time on this device.',
  wrong_year: 'Check the date and time on this device.',
};

/** Why the server holds a bill made without internet, or wants staff to look at it. */
export const REASONS: Readonly<Record<string, string>> = {
  already_billed: 'The same items were billed twice without internet. Only the other bill counts.',
  amount_wrong: 'The amounts do not add up.',
  bill_void: 'The bill is void.',
  buyer_needs_gst: 'It is for a business with a GSTIN, but made without GST registration.',
  details_differ: 'The details of the restaurant on it are not the ones on the server.',
  details_unknown: 'The server does not know the details of the restaurant on it.',
  has_refunds: 'The bill has a refund.',
  id_used: 'Another bill was saved under the same id.',
  no_numbers_left: 'Its number is not possible.',
  no_service_charge: 'The bill has no service charge.',
  number_taken: 'Another bill has the same number.',
  old_tax_rules: 'It was made with the tax settings from before they were changed.',
  order_changed: 'The order is not the same any more. Compare it with the bill.',
  order_missing: 'The order on it is not on the server.',
  practice_order: 'It is for a practice order.',
  tax_differs: 'The tax settings on it are not the ones on the server.',
  tax_type_mismatch: 'The GST type does not fit the GSTIN.',
  tax_unknown: 'The server does not know the tax settings on it.',
  total_changed: 'The amount to pay changed after it was split. Split it again.',
  wrong_series: 'Its number belongs to another device.',
  wrong_year: 'Its number is from another financial year.',
};
