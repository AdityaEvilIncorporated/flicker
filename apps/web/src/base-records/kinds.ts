import type { ForKitchen } from '@flicker/dock-sdk/ui';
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
  /** What its records mean for the cook, by kind. */
  readonly forKitchen?: ForKitchen;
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

export interface Records {
  readonly kinds: readonly QrKind[];
  readonly requests: readonly QrRequest[];
  /** Each dock has its own words: one code can mean something else to another dock. */
  readonly forKitchen: ForKitchen;
  readonly reasonsOf: (kind: string) => Readonly<Record<string, string>>;
}

export async function loadRecords(): Promise<Records> {
  const reasons = new Map<string, Readonly<Record<string, string>>>();
  const modules = await Promise.all(
    Object.entries(found).map(async ([path, load]) => {
      const module = await load();
      const dockId = /docks\/([^/]+)\/ui/.exec(path)?.[1];
      if (dockId !== undefined) reasons.set(dockId, module.reasons ?? {});
      return module;
    }),
  );
  if (BROWSER_TEST) modules.push(trial());
  return {
    kinds: modules.flatMap((m) => m.kinds ?? []),
    requests: modules.flatMap((m) => m.requests ?? []),
    forKitchen: Object.assign({}, ...modules.map((m) => m.forKitchen)) as ForKitchen,
    reasonsOf: (kind) => reasons.get(kind.split('.')[0] ?? '') ?? {},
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
