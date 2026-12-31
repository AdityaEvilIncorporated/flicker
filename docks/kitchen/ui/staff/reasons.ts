/** Plain words for what Kitchen says when it holds a change made without internet. */
export const REASONS: Readonly<Record<string, string>> = {
  cancelled_meanwhile: 'It had been cancelled meanwhile, and was made all the same.',
  id_used: 'It was already saved with something else in it. Compare the two.',
  missing_record: 'The kitchen does not have the order it belongs to.',
  moved_by_someone: 'Someone else had moved it on meanwhile.',
  not_typed_here: 'That order was not typed in the kitchen. Add to it where it was taken.',
  order_closed:
    'The cook took something back after the order was paid and closed. It stays closed.',
  station_gone: 'Its station was removed.',
};
