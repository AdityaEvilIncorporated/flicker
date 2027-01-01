import type { QrKind } from '@flicker/station/qr';
import { closeBody, moveBody, openBody } from '../offline-bodies';
import { ACTION, KIND, MOVE, rupees } from './model';

/** How what a device saved looks in the list of saved records, and passed on by QR. */
const define = <T>(kind: QrKind<T>) => kind as QrKind;

export const kinds: readonly QrKind[] = [
  define({
    kind: KIND.open,
    body: openBody,
    view: ({ openingPaise }) => ({
      ...{ title: 'Shift opened', lines: [], totalPaise: openingPaise },
    }),
  }),
  define({
    kind: KIND.move,
    body: moveBody,
    view: ({ kind, amountPaise, reason }) => ({
      ...{ title: MOVE[kind], lines: [{ text: reason }], totalPaise: amountPaise },
    }),
    approval: ({ kind, amountPaise }) =>
      kind === 'safe'
        ? { action: ACTION, text: `${MOVE[kind]}: ${rupees(amountPaise)}` }
        : undefined,
  }),
  define({
    kind: KIND.close,
    body: closeBody,
    view: ({ countedPaise }) => ({
      ...{ title: 'Shift closed', lines: [], totalPaise: countedPaise },
    }),
  }),
];

export const reasons: Readonly<Record<string, string>> = {
  approval_missing: 'A manager has to allow this cash to leave the drawer.',
  cash_differs: 'The drawer was not what it should have been. Open the shift and say why.',
  id_used: 'Another record has the same id.',
  not_found: 'The shift it belongs to has not arrived.',
  other_counter: 'It belongs to the drawer of another counter.',
  shift_closed: 'That shift was closed already, on another device.',
  shift_open: 'Another shift was still open at this counter. Close that one, then accept this.',
};
