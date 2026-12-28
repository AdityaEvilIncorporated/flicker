import type { Database } from '@flicker/db';
import { checkDatabases, createStationApp, type StationOptions } from '@flicker/station';

export interface AppOptions extends StationOptions {
  readonly databases: {
    readonly control: Database;
    readonly data: Database;
  };
  readonly healthTimeoutMs?: number;
}

/** The API without a port, so tests can call it directly. */
export function createApp(options: AppOptions) {
  const app = createStationApp(options);

  app.get('/api/health', async (c) => {
    const result = await checkDatabases(
      options.databases,
      c.get('logger'),
      options.healthTimeoutMs,
    );
    return c.json(result, result.ok ? 200 : 503);
  });

  // Register feature routes here (one line per task).

  return app;
}
