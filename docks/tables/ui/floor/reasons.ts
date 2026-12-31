/** Plain words for what Tables says when it holds a change made without internet. */
export const REASONS: Readonly<Record<string, string>> = {
  changed_by_someone: 'They had been moved to another table meanwhile.',
  id_used: 'It was already saved with something else in it. Compare the two.',
  joined_another: 'They had joined another party meanwhile.',
  missing_record: 'The party it belongs to is not there.',
  not_served: 'Something they paid for has not been served.',
  orders_unpaid: 'An order is not paid. Mark it paid first, or close the table from the floor.',
  others_joined:
    'Others were seated there or joined them meanwhile. Free or move the table from the floor when they leave.',
  party_too_large: 'That is too many tables to join.',
  practice_apart: 'Practice tables and real tables cannot be mixed.',
  same_table: 'It names the same table twice.',
  table_closed: 'The table had already been freed.',
  table_not_found: 'That table is no longer there.',
  table_occupied: 'Someone else sits at that table.',
  table_taken:
    'Someone else seated this table too. Both are shown as one party: check who sits there.',
  unpaid: 'Something is not paid. Mark it paid first, or close the table from the floor.',
};
