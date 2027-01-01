import { createLiveFeed } from './feed';
import { STAFF_ROLES } from '@flicker/station/staff';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  dockNotice,
  findDinerScreen,
  findScreen,
  landing,
  menuEntries,
  navEntries,
  pastEntries,
  slotParts,
} from './registry';
import {
  callServer,
  isNoAnswer,
  mayPass,
  onServerNews,
  prepareWhile,
  saveOnlyIn,
  ServerError,
} from './server';
import { ROLES, type DockState, type DockSwitch, type DockUi, type Role } from './types';

const Nothing = () => null;
const load = async () => ({ default: Nothing });
const ui = (id: string, landsFor: DockUi['screens'][number]['landsFor'] = []): DockUi => ({
  id,
  screens: [
    {
      path: 'board',
      title: id,
      icon: Nothing,
      roles: ['owner', 'kitchen'],
      nav: true,
      landsFor,
      load,
    },
    { path: 'setup', title: `${id} setup`, icon: Nothing, roles: ['owner'], load },
  ],
  parts: [{ slot: 'table.card', roles: ['owner', 'waiter'], load }],
});
const dock = (dockId: string, state: DockState, missingDocks: string[] = []): DockSwitch => ({
  dockId,
  name: dockId.toUpperCase(),
  state,
  missingDocks,
});

const uis = [ui('a'), ui('b', ['kitchen']), ui('c'), ui('d'), ui('e')];
const switches = [
  dock('a', 'on'),
  dock('b', 'on'),
  dock('c', 'stopped'),
  dock('d', 'off'),
  dock('e', 'unapproved'),
];
const readOnly = [dock('a', 'read_only'), dock('b', 'on')];

describe('what each role sees', () => {
  test('the roles are the roles of the server', () => {
    expect([...ROLES]).toEqual([...STAFF_ROLES]);
  });

  test('what a role reaches only by a link is in no menu, and still opens', () => {
    const linked = [
      { ...ui('a'), screens: ui('a').screens.map((s) => ({ ...s, byLink: ['kitchen'] as const })) },
    ];
    expect(menuEntries(linked, switches, 'kitchen')).toEqual([]);
    expect(menuEntries(linked, switches, 'owner')).toHaveLength(2);
    expect(findScreen(linked, switches, 'kitchen', '#/d/a/board/1').kind).toBe('screen');
  });

  test('switched-off and unapproved docks leave the menu, stopped ones stay', () => {
    expect(menuEntries(uis, switches, 'kitchen').map((e) => e.dock.dockId)).toEqual([
      // What the role starts on is first.
      'b',
      'a',
      'c',
    ]);
    expect(menuEntries(uis, switches, 'waiter')).toEqual([]);
    expect(pastEntries(uis, switches, 'owner').map((e) => e.screen.title)).toEqual([
      'd',
      'd setup',
    ]);
  });

  test('the bar holds three screens and a role can start on its own', () => {
    const all = menuEntries(uis, switches, 'owner');
    const bar = navEntries(all);
    expect(bar.filter((e) => !e.wideOnly).map((e) => e.href)).toEqual([
      '#/d/a/board',
      '#/d/b/board',
      '#/d/c/board',
    ]);
    // A wide screen has room for the rest too.
    expect(bar).toHaveLength(all.filter((e) => e.screen.nav).length);
    // One that comes last takes a place only if there is one left, and is always in the wide menu.
    const [first, ...others] = all.filter((e) => e.screen.nav === true);
    if (!first) throw new Error('missing');
    const last = { ...first, screen: { ...first.screen, nav: 'last' as const } };
    expect(navEntries([last, ...others]).map((e) => e.wideOnly)).toEqual([
      ...others.map((_, i) => i >= 3),
      others.length >= 3,
    ]);
    expect(navEntries([last, first, ...others]).at(-1)).toMatchObject({ wideOnly: true });
    expect(landing(menuEntries(uis, switches, 'kitchen'), 'kitchen')?.href).toBe('#/d/b/board');
    expect(landing(all, 'owner')).toBeUndefined();
  });

  test('an address opens past records but not another role’s or an unapproved screen', () => {
    expect(findScreen(uis, switches, 'owner', '#/d/d/board/42')).toMatchObject({
      kind: 'screen',
      rest: '42',
    });
    expect(findScreen(uis, switches, 'kitchen', '#/d/a/setup').kind).toBe('none');
    // Past records of a switched-off dock are for the owner and managers.
    expect(findScreen(uis, switches, 'kitchen', '#/d/d/board').kind).toBe('none');
    expect(findScreen(uis, switches, 'owner', '#/d/e/board').kind).toBe('none');
    expect(findScreen(uis, switches, 'owner', '#/nonsense').kind).toBe('none');
  });

  test('a dock that takes no new work says why', () => {
    expect(dockNotice(dock('a', 'on'), switches, 'waiter')).toBeUndefined();
    expect(dockNotice(dock('c', 'stopped'), switches, 'waiter')).toContain('stopped');
    expect(dockNotice(dock('d', 'off'), switches, 'waiter')).toContain('switched off');
    expect(dockNotice(dock('x', 'missing_dependency', ['a']), switches, 'waiter')).toContain(
      'needs A',
    );
  });

  test('only working docks put parts in another screen', () => {
    expect(slotParts(uis, switches, 'waiter', 'table.card').map((p) => p.dockId)).toEqual([
      'a',
      'b',
    ]);
    expect(slotParts(uis, switches, 'kitchen', 'table.card')).toEqual([]);
  });

  test('a read-only dock stays where it was, and begins nothing', () => {
    expect(menuEntries(uis, readOnly, 'owner').map((e) => e.dock.dockId)).toContain('a');
    expect(pastEntries(uis, readOnly, 'owner')).toEqual([]);
    expect(findScreen(uis, readOnly, 'kitchen', '#/d/a/board').kind).toBe('screen');
    expect(landing(menuEntries(uis, [dock('b', 'read_only')], 'kitchen'), 'kitchen')?.href).toBe(
      '#/d/b/board',
    );
    expect(slotParts(uis, readOnly, 'waiter', 'table.card')).toMatchObject([
      { dockId: 'a', canChange: false },
      { dockId: 'b', canChange: true },
    ]);
    // A screen that only begins something is not offered, and says so to whoever is on it.
    const starts = ui('s');
    const pad = { ...starts, screens: starts.screens.map((s) => ({ ...s, onlyNew: true })) };
    expect(menuEntries([pad], [dock('s', 'read_only')], 'owner')).toEqual([]);
    expect(menuEntries([pad], [dock('s', 'on')], 'owner')).not.toEqual([]);
    expect(findScreen([pad], [dock('s', 'read_only')], 'owner', '#/d/s/board').kind).toBe('screen');
    const says = (role: Role) => dockNotice(dock('a', 'read_only'), readOnly, role);
    expect(says('waiter')).toBe(
      'A is read-only for now. You can finish what is open. Ask the owner about the rest.',
    );
    expect(says('owner')).toBe('A is read-only for now. You can finish what is open.');
  });

  test('a diner opens only the docks named as open', () => {
    const diner = [{ id: 'a', screens: [{ path: 'menu', load }] }];
    expect(findDinerScreen(diner, ['a'], '#/d/a/menu')).toMatchObject({ dockId: 'a', rest: '' });
    expect(findDinerScreen(diner, [], '#/d/a/menu')).toBeUndefined();
  });
});

describe('calling the server', () => {
  afterEach(() => vi.unstubAllGlobals());

  const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => {
    const request = vi.fn<typeof fetch>(async () => Response.json(body, { status, headers }));
    vi.stubGlobal('fetch', request);
    return request;
  };
  const sent = (request: ReturnType<typeof answer>) =>
    request.mock.calls[0]?.[1]?.headers as Record<string, string>;

  test('a write carries the record id of its body, a read carries none', async () => {
    const write = answer(201, {});
    await callServer('/api/x', { method: 'POST', body: { id: 'record-1' } });
    expect(sent(write)['X-Record-Id']).toBe('record-1');
    expect(sent(write)['X-Background']).toBeUndefined();

    const read = answer(200, {});
    await callServer('/api/x', { background: true });
    expect(sent(read)).toEqual({ 'X-Background': '1' });
  });

  test('a write names the restaurant on the screen, while there is one', async () => {
    saveOnlyIn('restaurant-1');
    const write = answer(200, {});
    await callServer('/api/x', { method: 'PUT', body: {} });
    expect(sent(write)['X-Restaurant']).toBe('restaurant-1');
    saveOnlyIn(undefined);
    const signIn = answer(200, {});
    await callServer('/api/x', { method: 'POST', body: {} });
    expect(sent(signIn)).not.toHaveProperty('X-Restaurant');
  });

  test('tells the app when the sign-in ended or a dock is off', async () => {
    const news: string[] = [];
    const stop = onServerNews((n) => news.push(n));
    answer(401, { error: { code: 'PIN_INCORRECT' } });
    await expect(callServer('/api/x')).rejects.toBeInstanceOf(ServerError);
    expect(news).toEqual([]);
    answer(401, { error: { code: 'UNAUTHORIZED' } });
    await expect(callServer('/api/x')).rejects.toMatchObject({ status: 401 });
    answer(403, { error: { code: 'FORBIDDEN' } }, { 'X-Dock-State': 'off' });
    await expect(callServer('/api/x')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(news).toEqual(['signed_out', 'switches']);
    stop();
  });

  test('an owner who prepares hears that the request was answered, not that someone changed it', async () => {
    const news: string[] = [];
    const stop = onServerNews((n) => news.push(n));
    const refusal = { error: { code: 'CHANGED_MEANWHILE', message: 'Someone else changed this' } };
    prepareWhile(() => true);
    answer(409, refusal);
    await expect(callServer('/api/x')).rejects.toMatchObject({
      code: 'ANSWERED',
      message: 'Your request was answered. Try again.',
    });
    answer(409, refusal);
    await expect(callServer('/api/x', { quiet: true })).rejects.toMatchObject({ code: 'ANSWERED' });
    prepareWhile(() => false);
    answer(409, refusal);
    await expect(callServer('/api/x')).rejects.toMatchObject({ code: 'CHANGED_MEANWHILE' });
    expect(news).toEqual(['answered']);
    stop();
  });

  test('a busy server is asked again with the same record id, at most twice more', async () => {
    vi.useFakeTimers();
    try {
      const busy = () =>
        Response.json(
          { error: { code: 'SERVICE_UNAVAILABLE' } },
          { status: 503, headers: { 'Retry-After': '2' } },
        );
      const request = vi.fn<typeof fetch>(async () => busy());
      vi.stubGlobal('fetch', request);
      const failed = callServer('/api/x', { method: 'POST', body: {} }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(10_000);
      const error = await failed;
      // Whoever can keep it on the device does so now.
      expect(isNoAnswer(error)).toBe(true);
      expect(request).toHaveBeenCalledTimes(3);
      const ids = request.mock.calls.map(
        ([, init]) => (init?.headers as Record<string, string>)['X-Record-Id'],
      );
      expect(new Set(ids).size).toBe(1);

      request.mockImplementationOnce(async () => busy());
      request.mockImplementationOnce(async () => Response.json({ ok: true }));
      const saved = callServer('/api/x', { method: 'POST', body: {} });
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(saved).resolves.toEqual({ ok: true });

      // Someone who gives up while it waits is not kept waiting.
      const stop = new AbortController();
      const left = callServer('/api/x', { signal: stop.signal }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(100);
      stop.abort();
      expect(await left).not.toBeInstanceOf(ServerError);
      expect(request).toHaveBeenCalledTimes(6);
    } finally {
      vi.useRealTimers();
    }
  });

  test('what broke off or may pass is worth another try, a refusal is not', async () => {
    const failure = async () => {
      const error = await callServer('/api/x').catch((e: unknown) => e);
      if (!(error instanceof ServerError)) throw new Error('It should have failed');
      return error;
    };
    // A success whose answer stops half way.
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('{"items":['));
              setTimeout(() => c.error(new TypeError('network')));
            },
          }),
        ),
    );
    const cut = await failure();
    expect(cut).toMatchObject({ code: 'FAILED', status: 200 });
    expect(mayPass(cut)).toBe(true);
    for (const [status, again] of [
      [401, false],
      [403, false],
      [404, false],
      [429, true],
      [503, true],
    ] as const) {
      answer(status, {});
      expect(mayPass(await failure())).toBe(again);
    }
  });

  test('no connection has its own code', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('network');
    });
    await expect(callServer('/api/x')).rejects.toMatchObject({ code: 'OFFLINE' });
  });
});

describe('live feed', () => {
  test('fans out reloads and changes to active subscribers without leaking after unsubscribe', () => {
    const feed = createLiveFeed();
    const seenA: unknown[] = [];
    const seenB: unknown[] = [];
    const stopA = feed.subscribe((s) => seenA.push(s));
    const stopB = feed.subscribe((s) => seenB.push(s));
    feed.emitChange([]);
    expect(seenA).toEqual([]);
    const notices = [
      { kind: 'record', dockId: 'menu', recordId: '11111111-1111-4111-8111-111111111111' },
    ] as const;
    feed.emitChange(notices);
    stopA();
    feed.emitReload();
    stopB();
    expect(seenA).toEqual([{ kind: 'change', notices }]);
    expect(seenB).toEqual([{ kind: 'change', notices }, { kind: 'reload' }]);
  });
});
