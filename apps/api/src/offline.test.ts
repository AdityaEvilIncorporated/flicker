import type { Database } from '@flicker/db';
import { defineSyncKind } from '@flicker/station/offline/server';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { createApiOffline } from './offline';

// The whole way, with real cookies and a real browser, is in apps/web/e2e/offline.spec.ts.
test('the server does not start with a record kind of a dock that is not there', () => {
  const kind = defineSyncKind({
    kind: 'orders.order.add',
    dockId: 'orders',
    permission: 'orders.take',
    body: z.strictObject({}),
    save: async () => undefined,
  });
  const none = {} as Database;
  const options = {
    databases: { control: none, data: none },
    auth: { readSession: async () => null, endSession: async () => undefined },
    secret: 'unit-test-placeholder-only-value-not-real',
  };
  expect(() => createApiOffline({ ...options, kinds: [kind] })).toThrow('not mounted');
  expect(() => createApiOffline({ ...options, kinds: [] })).not.toThrow();
});
