import type { QrKind, QrRequest, QrView } from '@flicker/station/qr';
import { kindLabel, plainLines } from './words';

/**
 * A feature whose records can be shown and passed by QR puts `docks/<id>/ui/records.ts` beside its
 * screens, exporting `kinds` and, for diners' codes, `requests`. Found by path, like the screens.
 */
export interface RecordsModule {
  readonly kinds?: readonly QrKind[];
  readonly requests?: readonly QrRequest[];
  /** Plain words for the reasons this dock gives for holding a record, by their code. */
  readonly reasons?: Readonly<Record<string, string>>;
}

const found = import.meta.glob<RecordsModule>('../../../../docks/*/ui/records.ts');

declare const BROWSER_TEST: boolean;

/** The made-up kind of apps/api/e2e/offline-server.ts. Only in the build for browser tests. */
const trial = (): RecordsModule => ({
  kinds: [
    {
      kind: 'shop.sale.add',
      body: { parse: (body) => body },
      view: (body) => ({
        title: 'Sale',
        lines: [{ text: (body as { item: string }).item, amountPaise: 4500 }],
        totalPaise: 4500,
      }),
      approval: (body) =>
        (body as { item: string }).item.startsWith('cheaper')
          ? { action: 'prices.override', text: 'Price ₹45 to ₹40' }
          : undefined,
    },
  ],
});

export async function loadRecords(): Promise<Required<RecordsModule>> {
  const modules = await Promise.all(Object.values(found).map((load) => load()));
  if (BROWSER_TEST) modules.push(trial());
  return {
    kinds: modules.flatMap((m) => m.kinds ?? []),
    requests: modules.flatMap((m) => m.requests ?? []),
    reasons: Object.assign({}, ...modules.map((m) => m.reasons ?? {})) as Record<string, string>,
  };
}

/** What a record says about itself. A kind this app cannot read still gets a name. */
export function describe(kind: string, body: unknown, kinds: readonly QrKind[]): QrView {
  const known = kinds.find((k) => k.kind === kind);
  if (known) {
    try {
      return known.view(known.body.parse(body));
    } catch {
      // Made by an older or newer app.
    }
  }
  return { title: kindLabel(kind), lines: plainLines(body) };
}
