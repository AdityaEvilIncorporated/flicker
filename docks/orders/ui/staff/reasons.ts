/** Plain words for what Orders says when it holds an order made without internet. */
export const REASONS: Readonly<Record<string, string>> = {
  id_used: 'It was already saved with something else in it. Compare the two.',
  missing_record: 'The order it belongs to is not there.',
  not_paid: 'It has to be marked as paid first.',
  order_closed: 'The order was already finished.',
  order_full: 'The order is full.',
  other_amount: 'The amount paid is not what the order costs.',
  paid_cancelled: 'It was paid, but the order was cancelled.',
  paid_twice: 'It was marked as paid twice.',
  table_closed: 'The table was freed before this arrived.',
  table_not_found: 'That table is no longer there.',
  table_taken: 'Others were seated at that table meanwhile. The order is now with theirs.',
  token_twice: 'The same token was used twice.',
  total_too_large: 'The total is too large for one order.',
  wrong_step: 'The order had already moved on.',
};
