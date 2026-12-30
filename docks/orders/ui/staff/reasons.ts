/** Plain words for what Orders says when it holds an order made without internet. */
export const REASONS: Readonly<Record<string, string>> = {
  approval_missing:
    'It needs a manager’s PIN: a typed price, or something cancelled after it was sent.',
  cancelled_partly: 'Others added items meanwhile. Those are still on the order.',
  id_used: 'It was already saved with something else in it. Compare the two.',
  missing_record: 'The order it belongs to is not there.',
  not_paid: 'It has to be marked as paid first.',
  order_closed: 'The order was already finished.',
  order_full: 'The order is full.',
  order_paid: 'The guests had already paid this order.',
  other_amount: 'The amount paid is not what the order costs.',
  paid_cancelled: 'It was paid, but the order was cancelled.',
  paid_twice: 'It was marked as paid twice.',
  price_changed: 'A price is not the one on the menu now. The order keeps what the guest was told.',
  price_unchecked: 'A price could not be compared with the menu. The order keeps it.',
  sold_out:
    'Something on it was already sold out, so its price was not compared with the menu. The order keeps it.',
  table_closed: 'The table was freed before this arrived.',
  table_not_found: 'That table is no longer there.',
  table_taken: 'Others were seated at that table meanwhile. The order is now with theirs.',
  token_twice: 'The same token was used twice.',
  total_changed: 'What was cancelled does not cost what the device showed.',
  total_too_large: 'The total is too large for one order.',
  wrong_step: 'The order had already moved on.',
};
