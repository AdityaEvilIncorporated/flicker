import type { QrKind } from '@flicker/station/qr';
import { addBody, endBody } from '../offline-bodies';
import { ADD_KIND, BACK_WORDS, END_KIND, rupees } from './model';

/** How what a device saved looks in the list of saved records. */
const define = <T>(kind: QrKind<T>) => kind as QrKind;

export const kinds: readonly QrKind[] = [
  define({
    kind: ADD_KIND,
    body: addBody,
    view: ({ app, totalPaise }) => ({
      title: `Delivery: ${app.name} ${app.number}`,
      lines: [{ text: rupees(totalPaise) }],
    }),
  }),
  define({
    kind: END_KIND,
    body: endBody,
    view: (end) => ({
      title: `${end.step === 'delivered' ? 'Delivered' : 'Came back'}: ${end.shown ?? 'one run'}`,
      lines: [
        {
          text:
            end.step === 'delivered' ? `${rupees(end.cashPaise)} in cash` : BACK_WORDS[end.reason],
        },
      ],
    }),
  }),
];

export const reasons: Readonly<Record<string, string>> = {
  id_used: 'Another record has the same id.',
  moved_on: 'Somebody at the counter said something else about this delivery.',
  no_rider: 'Cash was typed, but the app’s own rider had it.',
  not_found: 'This delivery is not in this restaurant.',
  not_yours: 'This run was given to somebody else.',
  number_taken: 'This order number is in the log already.',
};
