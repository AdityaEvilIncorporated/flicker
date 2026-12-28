import { serve } from '@hono/node-server';
import { createApp } from './app';

// Local only: in production the tunnel reaches it on this machine.
const port = Number(process.env['PORT'] ?? 3000);
serve({ fetch: createApp().fetch, port, hostname: '127.0.0.1' }, () => {
  process.stdout.write(`API on http://127.0.0.1:${port}\n`);
});
