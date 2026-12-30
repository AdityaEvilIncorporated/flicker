import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AppError } from '../src/errors';
import { connectLive, type LiveConnection } from './client';
import { createLiveHub, type LiveHub, type LiveScreen, type VisitScreen } from './hub';
import {
  tellScreens,
  tellVisit,
  tellVisits,
  tellVisitsEnded,
  withNotices,
  type LiveNotice,
  type RecordLiveNotice,
} from './notices';
import { assertLiveNotice, assertRecordNotice, parseLiveId, parseLiveNotice } from './wire';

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

  test('a locked kitchen screen hears of its dock and of switches, and of nothing else', async () => {
    const hub = createLiveHub();
    const record = (dockId: string): LiveNotice => ({
      kind: 'record',
      dockId,
      recordId: randomUUID(),
    });
    let allowed = true;
    const kitchen = reader(
      hub.open(screen(A, { dockId: 'kitchen', stillAllowed: async () => allowed })),
    );
    const all = reader(hub.open(screen(A)));
    const elsewhere = reader(hub.open(screen(B, { dockId: 'kitchen' })));
    for (const dockId of ['orders', 'orders', 'customers']) hub.publish(A, record(dockId));
    hub.publish(A, record('kitchen'));
    hub.publish(A, { kind: 'switches' });
    await settle();
    expect(kitchen.text).not.toMatch(/orders|customers/);
    expect(kitchen.text).toContain('"dockId":"kitchen"');
    expect(kitchen.text).toContain('switches');
    // Its numbers do not show how much else goes on, and have no gap, which would mean a reload.
    expect(lastId(kitchen.text)).toMatch(/\.2$/);
    expect(lastId(all.text)).toMatch(/\.5$/);
    expect(elsewhere.text).not.toContain('"dockId"');
    // Coming back with the number of the whole channel does not get what others hear.
    const back = reader(
      hub.open(screen(A, { dockId: 'kitchen', after: lastId(all.text)?.replace('.5', '.0') })),
    );
    await settle();
    expect(back.text).toContain('reload');
    expect(back.text).not.toContain('orders');
    allowed = false;
    hub.recheck({ tenantId: A });
    await settle();
    expect([kitchen.ended, all.ended]).toEqual([true, false]);
    hub.stop();
  });

  test('phones and public pages of one restaurant are told to load again, or of all', async () => {
    const hub = createLiveHub({ reloadSpreadMs: 20 });
    const visit = randomUUID();
    const phone = (tenantId: string, after?: string) =>
      reader(
        hub.openVisit({
          tenantId,
          visitId: visit,
          address: '10.0.0.1',
          after,
          stillAllowed: async () => true,
        }),
      );
    const a = phone(A);
    const page = reader(
      hub.openPublic({
        tenantId: A,
        address: '10.0.0.1',
        after: undefined,
        stillAllowed: async () => true,
      }),
    );
    const b = phone(B);
    const staff = reader(hub.open(screen(A)));
    const reloads = () =>
      [a, page, b, staff].map((r) => [...r.text.matchAll(/event: reload/g)].length);
    await settle();
    const known = lastId(a.text);
    expect(reloads()).toEqual([1, 1, 1, 1]);
    hub.reloadDiners(A);
    await vi.waitFor(() => expect(reloads()).toEqual([2, 2, 1, 1]));
    hub.reloadDiners();
    await vi.waitFor(() => expect(reloads()).toEqual([3, 3, 2, 1]));
    // A phone that was away in that moment hears of it when it is back.
    const back = phone(A, known);
    await settle();
    expect([...back.text.matchAll(/event: reload/g)]).toHaveLength(2);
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
      hub
        .open(screen(A, { after: new Headers(init.headers).get('last-event-id') ?? undefined }))
        // A real request also ends its answer when the page gives it up.
        .pipeThrough(new TransformStream(), init.signal ? { signal: init.signal } : {}),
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

  test('connects afresh at once when the browser is online again', async () => {
    const hub = createLiveHub();
    const seen = page(from(hub));
    await settle(30);
    connection?.retryNow();
    await settle(5);
    expect(seen.requests).toHaveLength(2);
    hub.publish(A, settings('menu'));
    await settle(150);
    // It loads again, because a load the last notice asked for may have failed without a network.
    expect(seen.reloads).toBe(2);
    expect(seen.changes).toEqual([[settings('menu')]]);
    hub.stop();
  });

  test('waking up replaces a line that went quiet, and keeps one that did not', async () => {
    const hub = createLiveHub(); // Its first sign of life is 30 seconds away.
    const seen = page(from(hub));
    await settle(30);
    connection?.wake();
    await settle(30);
    expect(seen.requests).toHaveLength(1);
    await settle(70); // Quiet for over half of the 200 ms after which the page gives up.
    connection?.wake();
    await settle(5);
    expect(seen.requests).toHaveLength(2);
    hub.stop();
  });

  test('a notice it does not know is skipped, and is no gap', async () => {
    const run = randomUUID();
    const change = (n: number, notice: object) =>
      `id: ${run}.${n}\nevent: change\ndata: ${JSON.stringify(notice)}\n\n`;
    const seen = page(
      () =>
        new Response(
          new ReadableStream({
            start: (c) =>
              c.enqueue(
                new TextEncoder().encode(
                  `id: ${run}.0\nevent: reload\ndata: {}\n\n${change(1, { kind: 'later' })}${change(2, settings('menu'))}`,
                ),
              ),
          }),
        ),
    );
    await settle(150);
    expect(seen.reloads).toBe(1);
    expect(seen.changes).toEqual([[settings('menu')]]);
  });

  test('stops immediately on visit_ended without retrying', async () => {
    const seen = page(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('id: ended\nevent: visit_ended\ndata: {}\n\n'));
              c.close();
            },
          }),
        ),
    );
    await settle(120);
    expect(seen.signedOut).toBe(1);
    expect(seen.requests).toHaveLength(1);
  });

  test('reloads if a change event skips a sequence number', async () => {
    const run = randomUUID();
    const recordId = randomUUID();
    const seen = page(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              const enc = new TextEncoder();
              c.enqueue(enc.encode(`id: ${run}.0\nevent: reload\ndata: {}\n\n`));
              c.enqueue(
                enc.encode(
                  `id: ${run}.2\nevent: change\ndata: ${JSON.stringify({ kind: 'record', dockId: 'cart', recordId })}\n\n`,
                ),
              );
              c.close();
            },
          }),
        ),
    );
    await settle(80);
    expect(seen.reloads).toBeGreaterThanOrEqual(2);
    expect(seen.changes).toEqual([]);
  });

  test('drops notices carrying names, prices, or notes', async () => {
    const run = randomUUID();
    const recordId = randomUUID();
    const seen = page(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              const enc = new TextEncoder();
              c.enqueue(enc.encode(`id: ${run}.0\nevent: reload\ndata: {}\n\n`));
              c.enqueue(
                enc.encode(
                  `id: ${run}.1\nevent: change\ndata: ${JSON.stringify({ kind: 'record', dockId: 'cart', recordId, note: 'extra spicy', price: 250 })}\n\n`,
                ),
              );
            },
          }),
        ),
    );
    await settle(150);
    expect(seen.changes).toEqual([]);
  });
});

describe('wire validation', () => {
  const id = randomUUID();

  test('accepts only strict ids-only notices and rejects extra fields or personal data', () => {
    expect(parseLiveNotice({ kind: 'switches' })).toEqual({ kind: 'switches' });
    expect(parseLiveNotice({ kind: 'settings', dockId: 'menu-1' })).toEqual({
      kind: 'settings',
      dockId: 'menu-1',
    });
    expect(
      parseLiveNotice({ kind: 'record', dockId: 'orders', recordId: id.toUpperCase() }),
    ).toEqual({
      kind: 'record',
      dockId: 'orders',
      recordId: id.toLowerCase(),
    });
    expect(parseLiveId(id.toUpperCase())).toBe(id.toLowerCase());
    expect(() => parseLiveId('Asha +919000012345')).toThrow('uuid required');

    for (const bad of [
      null,
      [],
      'switches',
      { kind: 'switches', extra: 'x' },
      JSON.parse('{"kind":"switches","__proto__":{"a":1}}'),
      { kind: 'settings', dockId: 'Menu' },
      { kind: 'settings', dockId: 'menu', name: 'Paneer' },
      { kind: 'record', dockId: 'orders', recordId: 'Asha' },
      { kind: 'record', dockId: 'orders', recordId: id, price: 19900 },
      { kind: 'record', dockId: 'orders', recordId: id, note: 'no onion' },
      { kind: 'record', dockId: 'orders', recordId: id, phone: '9000012345' },
    ]) {
      expect(parseLiveNotice(bad)).toBeUndefined();
      expect(() => assertLiveNotice(bad)).toThrow('Invalid live notice: ids only');
    }

    expect(() => assertRecordNotice({ kind: 'switches' })).toThrow('record ids only');
    expect(() => assertRecordNotice({ kind: 'settings', dockId: 'menu' })).toThrow(
      'record ids only',
    );
  });
});

describe('visit channels on the hub', () => {
  const visitScreen = (
    tenantId: string,
    visitId: string,
    more: Partial<VisitScreen> = {},
  ): VisitScreen => ({
    tenantId,
    visitId,
    address: 'local',
    after: undefined,
    stillAllowed: async () => true,
    ...more,
  });
  const recordNotice = (dockId: string, recordId: string): RecordLiveNotice => ({
    kind: 'record',
    dockId,
    recordId,
  });

  test('isolates visits across same table, different tables, different tenants, and staff', async () => {
    const hub = createLiveHub();
    const visit1 = randomUUID();
    const visit2 = randomUUID();
    const sharedId = randomUUID();
    const cart1 = randomUUID();
    const cart2 = randomUUID();
    const staffRec = randomUUID();

    const sA = reader(hub.open(screen(A)));
    const sB = reader(hub.open(screen(B)));
    const vA1 = reader(hub.openVisit(visitScreen(A, visit1)));
    const vA2 = reader(hub.openVisit(visitScreen(A, visit2)));
    const vAShared = reader(hub.openVisit(visitScreen(A, sharedId)));
    const vBShared = reader(hub.openVisit(visitScreen(B, sharedId)));

    hub.publishVisit(A, visit1, recordNotice('cart', cart1));
    hub.publishVisit(A, visit2, recordNotice('cart', cart2));
    hub.publishVisit(A, sharedId, recordNotice('cart', cart1));
    hub.publish(A, recordNotice('orders', staffRec));
    hub.publishAll({ kind: 'switches' });
    await settle();

    expect(vA1.text).toContain(cart1);
    expect(vA1.text).not.toContain(cart2);
    expect(vA1.text).not.toContain(staffRec);
    expect(vA1.text).not.toContain('switches');

    expect(vA2.text).toContain(cart2);
    expect(vA2.text).not.toContain(cart1);
    expect(vA2.text).not.toContain(staffRec);
    expect(vA2.text).not.toContain('switches');

    expect(vAShared.text).toContain(cart1);
    expect(vBShared.text).not.toContain(cart1);
    expect(vBShared.text).not.toContain('switches');

    expect(sA.text).toContain(staffRec);
    expect(sA.text).toContain('switches');
    expect(sA.text).not.toContain(cart1);
    expect(sB.text).not.toContain(staffRec);
    expect(sB.text).toContain('switches');
    // Independent per-visit sequence numbers.
    expect(lastId(vA1.text)).toMatch(/\.1$/);
    expect(lastId(vA2.text)).toMatch(/\.1$/);
    hub.stop();
  });

  test('ends visits immediately, frees channels, and preserves other visits', async () => {
    const hub = createLiveHub();
    const visit1 = randomUUID();
    const visit2 = randomUUID();
    let allowed1 = true;
    const v1 = reader(
      hub.openVisit(visitScreen(A, visit1, { stillAllowed: async () => allowed1 })),
    );
    const v2 = reader(hub.openVisit(visitScreen(A, visit2)));
    const vB = reader(hub.openVisit(visitScreen(B, visit1)));
    await settle();
    expect(hub.counts()).toEqual({ staff: 0, diners: 3, visitChannels: 3 });

    allowed1 = false;
    hub.recheckVisits(A, [visit1]);
    await settle();

    expect(v1.ended).toBe(true);
    expect(v1.text).toContain('event: visit_ended');
    expect(v2.ended).toBe(false);
    expect(vB.ended).toBe(false);
    expect(hub.counts()).toEqual({ staff: 0, diners: 2, visitChannels: 2 });

    const later = randomUUID();
    hub.publishVisit(A, visit1, recordNotice('cart', later));
    hub.publishVisit(A, visit2, recordNotice('cart', later));
    await settle();
    expect(v1.text).not.toContain(later);
    expect(v2.text).toContain(later);
    hub.stop();
    expect(hub.counts()).toEqual({ staff: 0, diners: 0, visitChannels: 0 });
  });

  test('transient error on visit check closes without visit_ended so client can retry', async () => {
    const hub = createLiveHub({ beatMs: 25 });
    const visit1 = randomUUID();
    const stillAllowed = vi.fn(async () => true);
    const v1 = reader(hub.openVisit(visitScreen(A, visit1, { stillAllowed, jitter: true })));
    await settle(60);
    stillAllowed.mockRejectedValue(new Error('db down'));
    hub.recheckVisits(A, [visit1]);
    await settle(40);
    expect(v1.ended).toBe(true);
    expect(v1.text).not.toContain('event: visit_ended');
    hub.stop();
  });

  test('replays missed visit notices or sends reload after exceeding visitKeep', async () => {
    const hub = createLiveHub({ visitKeep: 2 });
    const visit1 = randomUUID();
    const r1 = randomUUID();
    const r2 = randomUUID();
    const r3 = randomUUID();

    const first = reader(hub.openVisit(visitScreen(A, visit1)));
    await settle();
    const after0 = lastId(first.text);
    await first.cancel();
    hub.publishVisit(A, visit1, recordNotice('cart', r1));
    hub.publishVisit(A, visit1, recordNotice('cart', r2));

    const back = reader(hub.openVisit(visitScreen(A, visit1, { after: after0 })));
    await settle();
    expect(back.text).not.toContain('event: reload');
    expect(back.text).toContain(r1);
    expect(back.text).toContain(r2);
    await back.cancel();

    hub.publishVisit(A, visit1, recordNotice('cart', r3));
    const tooLate = reader(hub.openVisit(visitScreen(A, visit1, { after: after0 })));
    await settle();
    expect(tooLate.text).toContain('event: reload');
    hub.stop();
  });

  test('enforces maxPerVisit and maxDinersPerTenant and releases slots on cancel', async () => {
    const hub = createLiveHub({ maxPerVisit: 2, maxDinersPerTenant: 3 });
    const v1 = randomUUID();
    const v2 = randomUUID();
    const s1 = reader(hub.openVisit(visitScreen(A, v1)));
    hub.openVisit(visitScreen(A, v1));
    expect(refusal(() => hub.openVisit(visitScreen(A, v1)))).toBe('RATE_LIMITED');
    hub.openVisit(visitScreen(A, v2));
    expect(refusal(() => hub.openVisit(visitScreen(A, randomUUID())))).toBe('RATE_LIMITED');
    expect(refusal(() => hub.openVisit(visitScreen(B, v1)))).toBeUndefined();
    await s1.cancel();
    expect(refusal(() => hub.openVisit(visitScreen(A, v1)))).toBeUndefined();
    hub.stop();
    expect(refusal(() => hub.openVisit(visitScreen(A, v1)))).toBe('SERVICE_UNAVAILABLE');
  });

  test('one address takes only its share of a restaurant and of the server', async () => {
    const hub = createLiveHub({ maxPerAddressInTenant: 2, maxPerAddress: 3 });
    const open = (tenantId: string, address: string) => () =>
      hub.openVisit(visitScreen(tenantId, randomUUID(), { address }));
    const first = reader(open(A, 'one')());
    open(A, 'one')();
    expect(refusal(open(A, 'one'))).toBe('RATE_LIMITED');
    expect(refusal(open(A, 'two'))).toBeUndefined();
    expect(refusal(open(B, 'one'))).toBeUndefined();
    expect(refusal(open(B, 'one'))).toBe('RATE_LIMITED');
    await first.cancel();
    expect(refusal(open(A, 'one'))).toBeUndefined();
    hub.stop();
  });

  test('a full restaurant on one Wi-Fi fits', () => {
    const hub = createLiveHub();
    for (let i = 0; i < 200; i++) hub.openVisit(visitScreen(A, randomUUID()));
    expect(hub.counts().diners).toBe(200);
    hub.stop();
  });

  test('public pages hear of their own restaurant only, and never take the place of visits', async () => {
    const hub = createLiveHub({ maxDiners: 1, maxPublicPerTenant: 2 });
    const look = (tenantId: string, stillAllowed = async () => true) =>
      hub.openPublic({ tenantId, address: 'local', after: undefined, stillAllowed });
    let open = true;
    const [a, b] = [reader(look(A, async () => open)), reader(look(B))];
    look(A);
    expect(refusal(() => look(A))).toBe('RATE_LIMITED');
    const visitId = randomUUID();
    const seated = reader(hub.openVisit(visitScreen(A, visitId)));
    expect(hub.counts()).toEqual({ staff: 0, diners: 4, visitChannels: 3 });

    const [dish, cart] = [randomUUID(), randomUUID()];
    hub.publishPublic(A, recordNotice('menu', dish));
    hub.publishVisit(A, visitId, recordNotice('cart', cart));
    hub.publish(A, { kind: 'switches' });
    await settle();
    expect(a.text).toContain(dish);
    expect(a.text).not.toContain(cart);
    expect(a.text).not.toContain('switches');
    expect(b.text).not.toContain(dish);
    expect(seated.text).not.toContain(dish);

    open = false;
    hub.recheckVisits(A);
    await settle();
    expect(a.text).toContain('event: visit_ended');
    hub.stop();
    expect(hub.counts().diners).toBe(0);
  });

  test('all restaurants together stay within what the server holds, without costing staff', async () => {
    const hub = createLiveHub({ maxDiners: 2 });
    const first = reader(hub.openVisit(visitScreen(A, randomUUID())));
    hub.openVisit(visitScreen(B, randomUUID()));
    expect(refusal(() => hub.openVisit(visitScreen(B, randomUUID())))).toBe('RATE_LIMITED');
    expect(refusal(() => hub.open(screen(B)))).toBeUndefined();
    await first.cancel();
    expect(refusal(() => hub.openVisit(visitScreen(B, randomUUID())))).toBeUndefined();
    expect(hub.counts().diners).toBe(2);
    hub.stop();
    expect(hub.counts().diners).toBe(0);
  });

  test('tellVisit, tellVisits, and tellVisitsEnded wait for commit and drop on failure', async () => {
    const v1 = randomUUID();
    const v2 = randomUUID();
    const rec = randomUUID();
    const publish = vi.fn();
    const publishVisit = vi.fn();
    const visitsEnded = vi.fn();

    await withNotices(
      async () => {
        tellVisit({ tenantId: A, visitId: v1.toUpperCase() }, { id: 'cart' }, rec.toUpperCase());
        tellVisits({ tenantId: A }, { id: 'cart' }, rec, [v1, v1.toUpperCase(), v2]);
        tellVisitsEnded({ tenantId: A }, [v2, v2.toUpperCase()]);
        expect(publishVisit).not.toHaveBeenCalled();
        expect(visitsEnded).not.toHaveBeenCalled();
      },
      publish,
      { publishVisit, visitsEnded },
    );

    expect(publish).not.toHaveBeenCalled();
    expect(visitsEnded).toHaveBeenCalledExactlyOnceWith([{ tenantId: A, visitIds: [v2] }]);
    expect(publishVisit).toHaveBeenCalledExactlyOnceWith([
      { tenantId: A, visitId: v1, notice: { kind: 'record', dockId: 'cart', recordId: rec } },
      { tenantId: A, visitId: v1, notice: { kind: 'record', dockId: 'cart', recordId: rec } },
      { tenantId: A, visitId: v2, notice: { kind: 'record', dockId: 'cart', recordId: rec } },
    ]);

    const failing = withNotices(
      async () => {
        tellVisit({ tenantId: A, visitId: v1 }, { id: 'cart' }, rec);
        tellVisitsEnded({ tenantId: A }, [v1]);
        throw new Error('rollback');
      },
      publish,
      { publishVisit, visitsEnded },
    );
    await expect(failing).rejects.toThrow('rollback');
    expect(publishVisit).toHaveBeenCalledTimes(1);
    expect(visitsEnded).toHaveBeenCalledTimes(1);
  });
});
