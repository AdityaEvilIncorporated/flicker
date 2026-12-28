import { Hono } from 'hono';

/** The API without a port, so tests can call it directly. */
export function createApp() {
  const app = new Hono();
  app.get('/api/health', (c) => c.json({ ok: true }));
  return app;
}
