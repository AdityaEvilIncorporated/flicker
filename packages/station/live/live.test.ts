import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AppError } from '../src/errors';
import { connectLive, type LiveConnection } from './client';
import { createLiveHub, type LiveHub, type LiveScreen } from './hub';
import { tellScreens, withNotices, type LiveNotice } from './notices';

const A = randomUUID();
const B = randomUUID();
const settings = (dockId: string): LiveNotice => ({ kind: 'settings', dockId });
const screen = (tenantId: string, more: Partial<LiveScreen> = {}): LiveScreen => ({
  tenantId,
  signIn: randomUUID(),
  after: undefined,
  cookies: new Set(),
  stillAllowed: async () => true,
  ...more,
});

/** Reads what has arrived so far. */
function reader(stream: ReadableStream<Uint8Array>) {
  const r = stream.getReader();
  const got = { text: '', ended: false, cancel: () => r.cancel() };
  void (async () => {
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      got.text += new TextDecoder().decode(value);
    }
    got.ended = true;
  })();
  return got;
}
const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const lastId = (text: string) => [...text.matchAll(/^id: (.+)$/gm)].at(-1)?.[1];
const refusal = (work: () => unknown) => {
  try {
    work();
  } catch (err) {
    return err instanceof AppError ? err.code : err;
  }
  return undefined;
};

describe('the hub', () => {
  test('tells only the screens of that restaurant', async () => {
    const hub = createLiveHub();
    const a = reader(hub.open(screen(A)));
    const b = reader(hub.open(screen(B)));
    hub.publish(A, settings('menu'));
    await settle();
    expect(a.text).toContain('"dockId":"menu"');
    expect(b.text).toContain('event: reload');
    expect(b.text).not.toContain('menu');
    hub.publishAll({ kind: 'switches' });
    await settle();
    expect(a.text).toContain('switches');
    expect(b.text).toContain('switches');
    hub.stop();
  });

  test('its numbers do not show how busy other restaurants are', async () => {
    const hub = createLiveHub();
    const a = reader(hub.open(screen(A)));
    const b = reader(hub.open(screen(B)));
    for (let i = 0; i < 5; i++) hub.publish(A, settings('menu'));
    hub.publish(B, settings('menu'));
    await settle();
    expect(lastId(a.text)).toMatch(/\.5$/);
    expect(lastId(b.text)).toMatch(/\.1$/);
    hub.stop();
  });

  test('a returning screen gets exactly what it missed', async () => {
    const hub = createLiveHub();
    const first = reader(hub.open(screen(A)));
    hub.publish(A, settings('one'));
    await settle();
    await first.cancel();
    hub.publish(A, settings('two'));
    hub.publish(A, settings('three'));
    const back = reader(hub.open(screen(A, { after: lastId(first.text) })));
    await settle();
    expect([...back.text.matchAll(/"dockId":"(\w+)"/g)].map((m) => m[1])).toEqual(['two', 'three']);
    expect(back.text).not.toContain('reload');
    hub.stop();
  });

  test('it loads everything again when what it missed is not known', async () => {
    const hub = createLiveHub({ keep: 2 });
    const first = reader(hub.open(screen(A)));
    await settle();
    const early = lastId(first.text);
    for (const id of ['one', 'two', 'three']) hub.publish(A, settings(id));
    await settle();
    const known = lastId(first.text) ?? '';
    const run = known.split('.')[0];
    const other = createLiveHub(); // As after a restart.
    const reopen = async (from: LiveHub, tenantId: string, after: string | undefined) => {
      const got = reader(from.open(screen(tenantId, { after })));
      await settle();
      return got.text;
    };
    expect(await reopen(hub, A, early)).toContain('reload');
    expect(await reopen(other, A, known)).toContain('reload');
    expect(await reopen(hub, B, known)).toContain('reload');
    for (const odd of [
      '',
      '.',
      `${run}.99`,
      `${run}.-1`,
      `${run}.3.1`,
      `${run}.x`,
      'x'.repeat(999),
    ]) {
      expect(await reopen(hub, A, odd)).toContain('reload');
    }
    expect(await reopen(hub, A, known)).not.toContain('reload');
    hub.stop();
    other.stop();
  });

  test('a sign-in that ended is disconnected at once, others stay', async () => {
    const hub = createLiveHub();
    let allowed = true;
    const lost = reader(hub.open(screen(A, { stillAllowed: async () => allowed })));
    const other = reader(hub.open(screen(A)));
    hub.recheck({ tenantId: A });
    await settle();
    expect(lost.ended).toBe(false);
    allowed = false;
    hub.recheck({ tenantId: A });
    await settle();
    expect(lost.ended).toBe(true);
    hub.publish(A, settings('later'));
    await settle();
    expect(lost.text).not.toContain('later');
    expect(other.text).toContain('later');
    hub.stop();
  });

  test('a check under way does not hide a change made meanwhile', async () => {
    const hub = createLiveHub();
    const answers: ((ok: boolean) => void)[] = [];
    const stillAllowed = () => new Promise<boolean>((resolve) => answers.push(resolve));
    const got = reader(hub.open(screen(A, { stillAllowed })));
    hub.recheck({ tenantId: A });
    hub.recheck({ tenantId: A });
    answers[0]?.(true);
    await settle();
    answers[1]?.(false);
    await settle();
    expect(got.ended).toBe(true);
    hub.stop();
  });

  test('a sign-in that ended while the connection was opening is noticed', async () => {
    const hub = createLiveHub();
    const got = reader(hub.open(screen(A, { stillAllowed: async () => false })));
    await settle();
    expect(got.ended).toBe(true);
    // The id it ends with is unknown, so connecting again loads everything.
    const back = reader(hub.open(screen(A, { after: lastId(got.text) })));
    await settle();
    expect(got.text).toContain('event: ended');
    expect(back.text).toContain('event: reload');
    hub.stop();
  });

  test('what a stuck screen has not read is cut off when the server stops', async () => {
    const hub = createLiveHub();
    const stuck = hub.open(screen(A));
    hub.publish(A, settings('menu'));
    hub.stop();
    await expect(stuck.getReader().read()).rejects.toThrow('stopped reading');
  });

  test('checks each sign-in by itself, and ends it when it cannot ask', async () => {
    const hub = createLiveHub({ beatMs: 20 });
    const stillAllowed = vi.fn(async () => true);
    const got = reader(hub.open(screen(A, { stillAllowed })));
    await settle(100);
    expect(stillAllowed.mock.calls.length).toBeGreaterThan(1);
    expect(got.ended).toBe(false);
    stillAllowed.mockRejectedValue(new Error('no database'));
    await settle(60);
    expect(got.ended).toBe(true);
    hub.stop();
  });

  test('finds the same browser by its cookies', async () => {
    const hub = createLiveHub();
    let signedIn = true;
    const no = async () => signedIn;
    const mine = reader(
      hub.open(screen(A, { cookies: new Set(['d=1', 's=2']), stillAllowed: no })),
    );
    const other = reader(hub.open(screen(A, { cookies: new Set(['d=9']), stillAllowed: no })));
    await settle();
    signedIn = false;
    hub.recheck({ cookies: new Set(['d=1', 's=3']) });
    await settle();
    expect(mine.ended).toBe(true);
    expect(other.ended).toBe(false);
    hub.stop();
  });

  test('limits connections, and gives the place back', async () => {
    const hub = createLiveHub({ maxPerSignIn: 2, maxPerTenant: 3 });
    const mine = { signIn: 'me' };
    const first = reader(hub.open(screen(A, mine)));
    hub.open(screen(A, mine));
    expect(refusal(() => hub.open(screen(A, mine)))).toBe('RATE_LIMITED');
    hub.open(screen(A));
    expect(refusal(() => hub.open(screen(A)))).toBe('RATE_LIMITED');
    expect(refusal(() => hub.open(screen(B)))).toBeUndefined();
    await first.cancel();
    expect(refusal(() => hub.open(screen(A, mine)))).toBeUndefined();
    hub.stop();
    expect(refusal(() => hub.open(screen(A)))).toBe('SERVICE_UNAVAILABLE');
  });

  test('a screen that stops reading is dropped instead of filling the memory', async () => {
    const hub = createLiveHub({ maxPerSignIn: 1 });
    hub.open(screen(A, { signIn: 'stuck' })); // Never read.
    for (let i = 0; i < 2_000; i++) hub.publish(A, settings('menu'));
    expect(refusal(() => hub.open(screen(A, { signIn: 'stuck' })))).toBeUndefined();
    hub.stop();
  });
});

describe('telling screens', () => {
  const id = randomUUID();

  test('waits until the work is finished, and says nothing if it failed', async () => {
    const publish = vi.fn();
    await withNotices(async () => {
      tellScreens({ tenantId: A }, { id: 'menu' }, id.toUpperCase());
      await settle();
      expect(publish).not.toHaveBeenCalled();
    }, publish);
    expect(publish).toHaveBeenCalledExactlyOnceWith([
      { tenantId: A, notice: { kind: 'record', dockId: 'menu', recordId: id } },
    ]);
    const failed = withNotices(async () => {
      tellScreens({ tenantId: A }, { id: 'menu' }, id);
      throw new Error('undone');
    }, publish);
    await expect(failed).rejects.toThrow('undone');
    expect(publish).toHaveBeenCalledTimes(1);
  });

  test('takes ids only', async () => {
    const work = async () => tellScreens({ tenantId: A }, { id: 'menu' }, 'Asha, table 4');
    await expect(withNotices(work, () => undefined)).rejects.toThrow();
  });
});

describe('the page', () => {
  let connection: LiveConnection | undefined;
  afterEach(() => connection?.close());

  function page(answer: (init: RequestInit) => Response) {
    const seen = {
      reloads: 0,
      changes: [] as (readonly LiveNotice[])[],
      signedOut: 0,
      requests: [] as Headers[],
    };
    connection = connectLive({
      onReload: () => seen.reloads++,
      onChange: (notices) => seen.changes.push(notices),
      onSignedOut: () => seen.signedOut++,
      firstRetryMs: 20,
      silenceMs: 200,
      fetch: async (_, init = {}) => {
        seen.requests.push(new Headers(init.headers));
        return answer(init);
      },
    });
    return seen;
  }
  const from = (hub: LiveHub) => (init: RequestInit) =>
    new Response(
      hub.open(screen(A, { after: new Headers(init.headers).get('last-event-id') ?? undefined })),
    );

  test('loads once, then hears of changes together and without repeats', async () => {
    const hub = createLiveHub();
    const seen = page(from(hub));
    await settle(50);
    expect(seen.reloads).toBe(1);
    for (const dock of ['menu', 'menu', 'orders']) hub.publish(A, settings(dock));
    await settle(200);
    expect(seen.changes).toEqual([[settings('menu'), settings('orders')]]);
    expect(seen.requests).toHaveLength(1);
    expect(seen.requests[0]?.get('x-background')).toBe('1');
    hub.stop();
  });

  test('loads everything again after a restart', async () => {
    let hub = createLiveHub();
    const seen = page((init) => from(hub)(init));
    await settle(50);
    hub.stop();
    hub = createLiveHub();
    await settle(100);
    expect(seen.reloads).toBe(2);
    expect(seen.requests).toHaveLength(2);
    hub.stop();
  });

  test('stops when nobody is signed in', async () => {
    const seen = page(() => new Response(null, { status: 401 }));
    await settle(100);
    expect(seen.signedOut).toBe(1);
    expect(seen.requests).toHaveLength(1);
  });

  test('waits longer after each failure', async () => {
    const seen = page(() => new Response(null, { status: 503 }));
    await settle(300);
    // 10 to 20 ms, then double each time. Without waiting longer it would be 15 or more.
    expect(seen.requests.length).toBeGreaterThan(2);
    expect(seen.requests.length).toBeLessThan(7);
    expect(seen.signedOut).toBe(0);
  });

  test('gives up on a connection that has gone silent', async () => {
    const seen = page(
      ({ signal }) =>
        new Response(
          new ReadableStream({
            start: (c) => signal?.addEventListener('abort', () => c.error(new Error('aborted'))),
          }),
        ),
    );
    await settle(350);
    expect(seen.requests.length).toBeGreaterThan(1);
  });
});
