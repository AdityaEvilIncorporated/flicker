import { randomUUID } from 'node:crypto';
import type { IsolationCases } from '@flicker/db/testing';

/** One entry per table. `pnpm check` runs these and fails when a table has none. */
export const isolationCases: IsolationCases = {
  dk_hello_notes: {
    row: (tenantId) => ({
      tenant_id: tenantId,
      id: randomUUID(),
      title: 'Prep note',
      status: 'open',
    }),
    change: { status: 'closed' },
  },
};
