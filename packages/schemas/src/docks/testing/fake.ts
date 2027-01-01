import type { CallAnswer, Callable, CallInput, DockCall, DockCallSet } from '../call';
import type { ChangeEntry, ChangeList } from '../sums';

/** What a pretend dock does for each call. Throwing means the test itself is wrong. */
export type Behaviour<S extends DockCallSet> = {
  readonly [K in keyof S]: (input: CallInput<S[K]>) => CallAnswer<S[K]>;
};

export interface Fake<S extends DockCallSet> {
  readonly calls: Callable<S>;
  /** Every call made, in order, also repeats and refused ones. */
  readonly asked: readonly { readonly call: keyof S; readonly input: unknown }[];
  /** The next time this call is made, answer this instead. */
  answerNext<K extends keyof S>(call: K, answer: CallAnswer<S[K]>): void;
  /**
   * `off`: changes are refused with `not_available`, and lookups follow their `whenOff`.
   * `not_approved`: every call is refused, as when the dock is not there at all.
   */
  setSwitch(state: 'on' | 'off' | 'not_approved'): void;
}

/**
 * Wraps a pretend dock in the rules every real one follows: input and answer must fit the contract,
 * and a repeated change gets the first answer without running again.
 */
export function makeFake<S extends DockCallSet>(contract: S, behaviour: Behaviour<S>): Fake<S> {
  const asked: { call: keyof S; input: unknown }[] = [];
  const done = new Map<string, { request: string; answer: unknown }>();
  const next = new Map<keyof S, unknown[]>();
  let state: 'on' | 'off' | 'not_approved' = 'on';

  const one = <K extends keyof S>(key: K) => {
    const call: DockCall = contract[key] as S[K];
    const reply = (answer: unknown) => call.answer.parse(answer) as CallAnswer<S[K]>;

    return async (raw: CallInput<S[K]>): Promise<CallAnswer<S[K]>> => {
      const input = call.input.parse(raw) as CallInput<S[K]>;
      asked.push({ call: key, input: structuredClone(input) });
      const { changeId } = input as { changeId: string };
      const request = `${String(key)} ${JSON.stringify(input)}`;
      const earlier = call.changes ? done.get(changeId) : undefined;
      if (earlier !== undefined) {
        return reply(
          earlier.request === request
            ? earlier.answer
            : { ok: false, refusal: { reason: 'id_used' } },
        );
      }
      if (state === 'not_approved' || (state === 'off' && call.whenOff === 'refuses'))
        return reply({ ok: false, refusal: { reason: 'not_available' } });
      const planned = next.get(key)?.shift();
      if (planned !== undefined) return reply(planned);
      if (!call.changes) return reply(behaviour[key](input));

      const answer = reply(behaviour[key](input));
      if ((answer as { ok: boolean }).ok) done.set(changeId, { request, answer });
      // A copy, so that a test changing its answer cannot change what a repeat gets.
      return structuredClone(answer);
    };
  };

  return {
    calls: Object.fromEntries(Object.keys(contract).map((key) => [key, one(key)])) as Callable<S>,
    asked,
    answerNext(call, answer) {
      next.set(call, [...(next.get(call) ?? []), answer]);
    },
    setSwitch(value) {
      state = value;
    },
  };
}

export const yes = <V>(value: V) => ({ ok: true, value }) as const;
export function no<const R extends string>(reason: R): { ok: false; refusal: { reason: R } };
export function no<const R extends string, D extends object>(
  reason: R,
  details: D,
): { ok: false; refusal: { reason: R } & D };
export function no(reason: string, details: object = {}) {
  return { ok: false, refusal: { reason, ...details } };
}

/** What a list of changes answers, from all there are, the newest first. */
export function pageOfChanges(
  all: readonly ChangeEntry[],
  after: string | null,
  limit: number,
): ChangeList {
  const start = after === null ? 0 : all.findIndex((c) => c.id === after) + 1;
  return {
    changes: structuredClone(all.slice(start, start + limit)),
    total: all.length,
    totalPaise: all.reduce((sum, c) => sum + c.amountPaise, 0),
  };
}
