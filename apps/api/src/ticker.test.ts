import type { Database } from '@flicker/db';
import { defineDock } from '@flicker/dock-sdk';
import { tellScreens } from '@flicker/station/live';
import { createLogger } from '@flicker/station';
import { expect, test } from 'vitest';
import { createDockTicker } from './ticker';

test('looks at every restaurant, tells its screens, and one failure stops nobody else', async () => {
  const manifest = {
    id: 'ticking',
    number: 9996,
    name: 'Ticking',
    screens: [],
    tables: [],
    capabilities: { provides: [], requires: [] },
    requiresDocks: [],
    usesDocks: [],
    events: { sends: [], consumes: [] },
    settings: {},
    setupQuestions: [],
    offline: { mode: 'none' as const, qrSupported: false },
    behaviour: { alone: 'Ticks in tests.', whenOff: 'Stops.' },
  };
  const [first, second] = [
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002',
  ];
  const told: string[] = [];
  const at = new Date('2027-01-05T06:00:00Z');
  const ticker = createDockTicker({
    dataDb: {
      withTenant: (_session: unknown, work: (tx: unknown) => Promise<unknown>) => work({}),
    } as unknown as Database,
    docks: [
      defineDock({
        manifest,
        registerRoutes: () => undefined,
        openItems: async () => ({ items: [], total: 0 }),
        async onTick({ session, now }) {
          expect(now).toEqual(at);
          if (session.tenantId === first) throw new Error('broken');
          tellScreens(session, manifest, session.tenantId);
        },
      }),
    ],
    listTenants: async () => [first, second],
    live: {
      publish: (tenantId) => told.push(tenantId),
      publishVisit: () => undefined,
      publishPublic: () => undefined,
    },
    logger: createLogger(),
    now: () => at,
  });
  await ticker.runOnce();
  expect(told).toEqual([second]);
});
