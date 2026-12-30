import type { Approval, HandoffRecord, OfflineClient } from '../offline/client';
import { OfflineError } from '../offline/client';
import { toCodes, type Scanned } from './codes';
import { readRequest } from './request';

/** What the person who accepts sees. */
export interface QrView {
  readonly title: string;
  readonly lines: readonly { readonly text: string; readonly amountPaise?: number }[];
  readonly totalPaise?: number;
}
/** A Zod schema is one. Must throw when the body is wrong. */
interface Parser<T> {
  parse(body: unknown): T;
}

/** How one kind of record looks to the person who accepts it. */
export interface QrKind<T = unknown> {
  /** The same as in `defineSyncKind`. */
  readonly kind: string;
  readonly body: Parser<T>;
  readonly view: (body: T) => QrView;
  /**
   * Changes of a price, cancelling and cash. The same rule as `approval` in `defineSyncKind`: the
   * server asks again. `text` says what is approved, such as "Filter coffee ₹45 to ₹40". `docks` are
   * those that are on, as far as this device knows.
   */
  readonly approval?: (
    body: T,
    docks: Readonly<Record<string, boolean>>,
  ) => { readonly action: string; readonly text: string } | undefined;
}
export const defineQrKind = <T>(kind: QrKind<T>) => kind as QrKind;

/** How a diner's request becomes a record that staff make. */
export interface QrRequest<T = unknown> {
  readonly kind: string;
  readonly body: Parser<T>;
  /**
   * Works everything out again from this device's own menu: names, prices, what is sold out. Take
   * only what the diner chose from the body, and check that it was meant for this restaurant.
   */
  readonly toRecord: (body: T, tools: RequestTools) => Promise<MadeRecord>;
}
export interface RequestTools {
  /** What the server answers at this address, or what this device kept from it. */
  readonly read: <A>(path: string) => Promise<A | undefined>;
}
export interface MadeRecord {
  readonly kind: string;
  readonly body: unknown;
  /** Only for the person who looks now, such as today's prices. Else the kind's own `view`. */
  readonly view?: QrView;
}
export const defineQrRequest = <T>(request: QrRequest<T>) => request as QrRequest;

export interface PreviewItem {
  readonly id: string;
  readonly kind: string;
  readonly view: QrView;
  /** On this device already. Accepting it changes nothing. */
  readonly here: boolean;
  /**
   * This device has the same id with something else in it, such as a diner's order that was changed
   * or priced differently since. Show it: accepting leaves it out and lets the others through.
   */
  readonly clash: boolean;
  /** Needs a manager. Only set for what is new here. */
  readonly needs?: { readonly action: string; readonly text: string };
}
export interface Preview {
  /**
   * staff: sealed by a device of this restaurant. diner: from a diner's phone, not checked by
   * anyone, so say that on the screen.
   */
  readonly source: 'staff' | 'diner';
  /** Who showed the code. Only for `staff`. */
  readonly from?: string;
  readonly items: readonly PreviewItem[];
  /** Ask for a manager's PIN and pass it to `accept`. False when the person here may do it alone. */
  readonly needsManager: boolean;
}

export type QrErrorCode =
  /** This app does not know such a record. It may be older than the app that showed the code. */
  | 'UNKNOWN_KIND'
  /** What the code holds is not a proper record. */
  | 'UNREADABLE'
  /** Too much for one set of codes. Send fewer records at a time. */
  | 'TOO_LARGE'
  /** A diner's request that cannot become a record. `text` says why, for staff to read. */
  | 'NOT_POSSIBLE';
/** Everything else fails with an `OfflineError`, as saving does. */
export class QrError extends Error {
  readonly code: QrErrorCode;
  readonly text: string | undefined;
  constructor(code: QrErrorCode, text?: string) {
    super(code);
    this.name = 'QrError';
    this.code = code;
    this.text = text;
  }
}

interface QrOptions {
  readonly offline: OfflineClient;
  readonly kinds: readonly QrKind[];
  readonly requests?: readonly QrRequest[];
  /** For requests that need this device's own data. Without it they find none. */
  readonly read?: RequestTools['read'];
}
interface OfStaff {
  readonly source: 'staff';
  readonly tenantId: string;
  readonly records: readonly HandoffRecord[];
}
interface OfDiner {
  readonly source: 'diner';
  readonly tenantId: string;
  readonly id: string;
  readonly kind: string;
  readonly body: unknown;
}

export function createQr({
  offline,
  kinds,
  requests = [],
  read = async () => undefined,
}: QrOptions) {
  /** What a preview stands for. Not on the preview itself, so that a screen cannot change it. */
  const inside = new WeakMap<Preview, OfStaff | OfDiner>();

  function look(kindName: string, body: unknown) {
    const kind = kinds.find((k) => k.kind === kindName);
    if (kind === undefined) throw new QrError('UNKNOWN_KIND');
    const parsed = parse(kind.body, body);
    return {
      view: kind.view(parsed),
      needs: kind.approval?.(parsed, offline.status().features.docks),
    };
  }
  function parse<T>(parser: Parser<T>, body: unknown): T {
    try {
      return parser.parse(body);
    } catch {
      throw new QrError('UNREADABLE');
    }
  }

  async function readStaff(bytes: Uint8Array): Promise<Preview> {
    const { tenantId, from, records } = await offline.openHandoff(bytes);
    const items = records.map(({ id, kind, body, here, clash }): PreviewItem => {
      const { view, needs } = look(kind, body);
      const isNew = !here && !clash;
      return { id, kind, view, here, clash, ...(needs !== undefined && isNew ? { needs } : {}) };
    });
    const person = await offline.person();
    const needsManager = items.some(
      ({ needs }) => needs !== undefined && person?.permissions.includes(needs.action) !== true,
    );
    const preview: Preview = { source: 'staff', from: from.name, items, needsManager };
    inside.set(preview, { source: 'staff', tenantId, records });
    return preview;
  }

  async function readDiner(bytes: Uint8Array): Promise<Preview> {
    const asked = readRequest(bytes);
    if (asked === undefined) throw new QrError('UNREADABLE');
    const request = requests.find((r) => r.kind === asked.kind);
    if (request === undefined) throw new QrError('UNKNOWN_KIND');
    const { id } = asked;
    const tenantId = await offline.restaurant();
    const made = await request.toRecord(parse(request.body, asked.body), { read });
    const { kind, body } = made;
    const { view, needs } = look(kind, body);
    // A diner may ask for food, never for something that a manager decides.
    if (needs !== undefined) throw new QrError('UNREADABLE');
    const mine = (await offline.records()).find((r) => r.id === id);
    const here = mine?.kind === kind && JSON.stringify(mine.body) === JSON.stringify(body);
    const item: PreviewItem = {
      id,
      kind,
      view: made.view ?? view,
      here,
      clash: mine !== undefined && !here,
    };
    const preview: Preview = { source: 'diner', items: [item], needsManager: false };
    inside.set(preview, { source: 'diner', tenantId, id, kind, body });
    return preview;
  }

  return {
    /** The codes for records of this device, by id. Show them all, in turn. */
    async send(ids: readonly string[]): Promise<readonly string[]> {
      const codes = await toCodes('sealed', await offline.handOver(ids));
      if (codes === undefined) throw new QrError('TOO_LARGE');
      return codes;
    },

    /** Shows what was scanned. Saves nothing. */
    async read({ content, bytes }: Scanned): Promise<Preview> {
      return content === 'sealed' ? readStaff(bytes) : readDiner(bytes);
    },

    /** A manager's PIN for everything in this preview that needs one. */
    async approve(
      preview: Preview,
      manager: { readonly staffId: string; readonly pin: string },
    ): Promise<readonly Approval[]> {
      const approvals: Approval[] = [];
      for (const { id, needs } of preview.items) {
        if (needs === undefined) continue;
        approvals.push(await offline.approve({ ...manager, action: needs.action, recordId: id }));
      }
      return approvals;
    },

    /**
     * Saves on this device what is new here, all or nothing. From there it goes to the server like
     * every other record. `added` leaves out what was here already, and what clashes.
     */
    async accept(
      preview: Preview,
      approvals: readonly Approval[] = [],
    ): Promise<{ readonly added: readonly string[] }> {
      const found = inside.get(preview);
      if (found === undefined) throw new Error('Not a preview from read()');
      if (found.source === 'staff') {
        const items = found.records.map(({ id, record }) => {
          const needs = preview.items.find((i) => i.id === id)?.needs;
          const approval = approvals.find((a) => a.recordId === id);
          return {
            record,
            ...(needs !== undefined ? { action: needs.action } : {}),
            ...(approval !== undefined ? { approval } : {}),
          };
        });
        return offline.takeIn(found.tenantId, items);
      }
      const { tenantId, id, kind, body } = found;
      if ((await offline.records()).some((r) => r.id === id)) return { added: [] };
      try {
        await offline.save(kind, body, { id, tenantId, fromRequest: true });
        return { added: [id] };
      } catch (err) {
        // Accepted in another tab a moment ago.
        if (err instanceof OfflineError && err.code === 'ID_IN_USE') return { added: [] };
        throw err;
      }
    },
  };
}
export type Qr = ReturnType<typeof createQr>;
