import { expect, test } from 'vitest';
import { createApp } from './app';

test('health answers', async () => {
  const res = await createApp().request('/api/health');
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
});

test('an unknown address is a 404', async () => {
  expect((await createApp().request('/api/nothing')).status).toBe(404);
});
