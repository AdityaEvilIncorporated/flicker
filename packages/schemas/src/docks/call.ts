import { z } from 'zod';
import { id } from './common';

export function refusal<const R extends string, S extends z.core.$ZodLooseShape = object>(
  reason: R,
  details?: S,
) {
  return z.strictObject({ reason: z.literal(reason), ...(details ?? ({} as S)) });
}

type Refusal = z.ZodObject<{ reason: z.ZodLiteral<string> }>;

/** Any call can be refused with these. */
const always = [
  /**
   * The other dock is not there, not approved, or off (see `whenOff`). Carry on without it if you
   * can. An event handler that needs the answer throws instead, so that the event is tried again.
   */
  refusal('not_available'),
  /** This kind of caller may not ask, or the staff member's role does not allow it. */
  refusal('not_allowed'),
] as const;

/** The same `changeId`, or the id of a new record, was already used for something else. */
const idUsed = refusal('id_used');

/**
 * On whose behalf a dock calls:
 * - `staff`: a signed-in staff member. Their role is checked as on the other dock's own routes.
 * - `diner`: a diner's visit. The asking dock first makes sure that it is about their own visit.
 * - `event`: an event handler or the server's own work, for the restaurant. There is no role.
 */
export type Caller = 'staff' | 'diner' | 'event';

function answer<V extends z.ZodType, const R extends readonly Refusal[]>(value: V, refusals: R) {
  return z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), value }),
    z.strictObject({
      ok: z.literal(false),
      refusal: z.discriminatedUnion('reason', [...always, ...refusals]),
    }),
  ]);
}

/**
 * A call that only looks something up. It still answers when the dock is switched off, stopped or
 * missing something it needs, because old records stay readable: an unpaid order does not vanish.
 */
export function read<I extends z.ZodType, V extends z.ZodType, const R extends readonly Refusal[]>(
  callers: readonly Caller[],
  input: I,
  value: V,
  refusals: R,
) {
  return {
    changes: false,
    whenOff: 'answers',
    callers,
    input,
    answer: answer(value, refusals),
  } as const;
}

/** A lookup that is only of use for new work, so it is `not_available` unless the dock is on. */
export function readWhenOn<
  I extends z.ZodType,
  V extends z.ZodType,
  const R extends readonly Refusal[],
>(callers: readonly Caller[], input: I, value: V, refusals: R) {
  return { ...read(callers, input, value, refusals), whenOff: 'refuses' } as const;
}

/**
 * A call that changes something. It is `not_available` unless the dock is on.
 *
 * The caller makes `changeId`: one for each change, and the same one when it tries again. A repeat
 * changes nothing and gets the first answer. An id is used once across all calls of a dock: a
 * request can use its record id for one change in each dock, and needs another for a second one.
 * A refusal is not kept, so the same call can succeed later.
 */
export function change<
  I extends z.core.$ZodLooseShape,
  V extends z.ZodType,
  const R extends readonly Refusal[],
>(callers: readonly Caller[], input: I, value: V, refusals: R) {
  return {
    changes: true,
    whenOff: 'refuses',
    callers,
    input: z.strictObject({ changeId: id, ...input }),
    answer: answer(value, [idUsed, ...refusals]),
  } as const;
}

/**
 * A change that only brings something open to its end, such as cancelling a line. A dock that is
 * read-only, because it is not paid for, still does it.
 */
export const finishing = <const C extends DockCall>(call: C) =>
  ({ ...call, finishes: true }) as const;

export interface DockCall {
  readonly changes: boolean;
  readonly whenOff: 'answers' | 'refuses';
  /** See `finishing`. */
  readonly finishes?: boolean;
  readonly callers: readonly Caller[];
  readonly input: z.ZodType;
  readonly answer: z.ZodType;
}
export type DockCallSet = Readonly<Record<string, DockCall>>;

export type CallInput<C extends DockCall> = z.infer<C['input']>;
export type CallAnswer<C extends DockCall> = z.infer<C['answer']>;

/** What the caller holds: one function for each call. */
export type Callable<S extends DockCallSet> = {
  readonly [K in keyof S]: (input: CallInput<S[K]>) => Promise<CallAnswer<S[K]>>;
};
