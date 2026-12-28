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
  /** The other dock is off, stopped, not approved or not there. Carry on without it. */
  refusal('not_available'),
  /** The person signed in may not do this. */
  refusal('not_allowed'),
] as const;

/** The same `changeId`, or the id of a new record, was already used for something else. */
const idUsed = refusal('id_used');

function answer<V extends z.ZodType, const R extends readonly Refusal[]>(value: V, refusals: R) {
  return z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), value }),
    z.strictObject({
      ok: z.literal(false),
      refusal: z.discriminatedUnion('reason', [...always, ...refusals]),
    }),
  ]);
}

/** A call that only looks something up. */
export function read<
  I extends z.core.$ZodLooseShape,
  V extends z.ZodType,
  const R extends readonly Refusal[],
>(input: I, value: V, refusals: R) {
  return { changes: false, input: z.strictObject(input), answer: answer(value, refusals) } as const;
}

/**
 * A call that changes something. The caller makes `changeId`: one for each change, and the same one
 * when it tries again. A repeat changes nothing and gets the first answer. A refusal is not kept, so
 * the same call can succeed later.
 */
export function change<
  I extends z.core.$ZodLooseShape,
  V extends z.ZodType,
  const R extends readonly Refusal[],
>(input: I, value: V, refusals: R) {
  return {
    changes: true,
    input: z.strictObject({ changeId: id, ...input }),
    answer: answer(value, [idUsed, ...refusals]),
  } as const;
}

export interface DockCall {
  readonly changes: boolean;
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
