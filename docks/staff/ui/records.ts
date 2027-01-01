import type { QrKind } from '@flicker/station/qr';
import { checkBody } from '../offline-bodies';
import { CHECK_KIND } from './model';

/** How what a device saved looks in the list of saved records. */
const define = <T>(kind: QrKind<T>) => kind as QrKind;

export const kinds: readonly QrKind[] = [
  define({
    kind: CHECK_KIND,
    body: checkBody,
    view: ({ action }) => ({ title: action === 'in' ? 'Checked in' : 'Checked out', lines: [] }),
  }),
];

export const reasons: Readonly<Record<string, string>> = {
  already_in: 'They were checked in already. Nothing is lost if you dismiss this.',
  code_old: 'The code they scanned was too old by then. Add the entry by hand.',
  code_unknown: 'The code they scanned is not from this restaurant.',
  id_used: 'Another record has the same id.',
  no_person: 'Nobody was signed in.',
  not_in: 'They were not checked in. Add the entry by hand.',
  overlaps: 'They have another entry at that time. Look at it in Who is here.',
  printed_off: 'The printed code was switched off.',
  read_only: 'Staff was read-only by then, so nobody could check in.',
  scan_needed: 'This device is not one that staff check in at, and no code was scanned.',
};
