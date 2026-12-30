/** Plain words for what Menu says when it holds a change made without internet. */
export const REASONS: Readonly<Record<string, string>> = {
  changed_by_someone:
    'Someone else changed this too, and theirs is on the menu. Accepting puts this change over it. What else they changed stays.',
  earlier_waits:
    'The same device made an earlier change to this. Decide that one first, then accept this.',
  later_saved:
    'The same device made a later change to this, and that one is on the menu. If something is still missing, change it by hand, then dismiss this.',
  does_not_fit:
    'It was changed so much meanwhile that this does not fit any more. Change it by hand, then dismiss this.',
  not_on_menu:
    'It is not on the menu now. If it was archived, bring it back first, then accept this.',
  id_used: 'It was already saved with something else in it. Compare the two.',
  name_taken:
    'Something else on the menu has that name by now. Rename that first, then accept this.',
  no_category: 'Its category is not on the menu.',
  no_tax: 'Its tax is not on the menu.',
  no_photo: 'Its photo is no longer there.',
  bad_part: 'Something in this combo is not on the menu, or cannot be part of one.',
  used_in_combo: 'It is part of a combo. Take it out of the combo first, then accept this.',
  category_not_empty: 'Items were added to it meanwhile. Move or archive them first.',
  menu_full: 'The menu has no room for more of these.',
  archive_full:
    'Too much is archived to add more. Bring something back from the archive and change that.',
};
