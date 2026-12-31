import { reasonText, type DeviceRecord, type OpenRecord } from '@flicker/dock-sdk/ui';
import type { OfflineFree, OfflineMerge, OfflineMove, OfflineSeat } from '../../offline-bodies';
import { sittingsOf, type Floor, type Sitting, type Table, type TileState } from './model';
import { REASONS } from './reasons';

/** The floor as the server gave it, with what this device saved since. Pure, so it is tested alone. */

const KIND = {
  seat: 'tables.sitting.seat',
  move: 'tables.sitting.move',
  merge: 'tables.sitting.merge',
  free: 'tables.sitting.free',
} as const;

const NOT_DONE: Record<string, string> = {
  [KIND.seat]: 'Seating them was not saved',
  [KIND.move]: 'Moving them was not saved',
  [KIND.merge]: 'Joining them was not saved',
  [KIND.free]: 'Freeing the table was not saved',
};
const NO_LONGER_FITS =
  'This device saved something about them that no longer fits. It is checked when it is sent.';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const text = (v: unknown): v is string => typeof v === 'string';
const isTable = (v: unknown) => isObject(v) && text(v['tableId']) && text(v['name']);
const areTexts = (v: unknown) => Array.isArray(v) && v.every(text);
const areTables = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every(isTable);

/** Enough to draw it. It may come from an older or newer app. */
const readable: Record<string, (body: Record<string, unknown>) => boolean> = {
  [KIND.seat]: (b) => isTable(b['table']),
  [KIND.move]: (b) =>
    text(b['sittingId']) && areTexts(b['sittings']) && areTables(b['from']) && areTables(b['to']),
  [KIND.merge]: (b) => text(b['sittingId']) && text(b['into']),
  [KIND.free]: (b) => text(b['sittingId']) && areTexts(b['sittings']) && areTables(b['tables']),
};

const FIRST_WINS: readonly TileState[] = [
  'overdue',
  'ready',
  'new_order',
  'bill_due',
  'seated',
  'paid',
  'free',
];
const sum = (a: number | null, b: number | null) =>
  a === null && b === null ? null : (a ?? 0) + (b ?? 0);

/** Two parties as one, as the server joins them. */
function joined(into: Sitting, from: Sitting): Sitting {
  const bills = [into.bill, from.bill];
  return {
    ...into,
    tables: [...into.tables, ...from.tables],
    mergedSittingIds: [...into.mergedSittingIds, from.sittingId, ...from.mergedSittingIds],
    guests: into.guests !== null && from.guests !== null ? into.guests + from.guests : null,
    bill: bills.includes('due') ? 'due' : bills.every((b) => b === 'paid') ? 'paid' : 'none',
    handlerStaffId: into.handlerStaffId ?? from.handlerStaffId,
    handlerName: into.handlerName ?? from.handlerName,
    issues: [...into.issues, ...from.issues],
    calls: [...into.calls, ...from.calls],
    state: FIRST_WINS.find((s) => s === into.state || s === from.state) ?? into.state,
    needsMe: into.needsMe || from.needsMe,
    owedPaise: sum(into.owedPaise, from.owedPaise),
    waitingOrders: into.waitingOrders + from.waitingOrders,
    readyOrders: into.readyOrders + from.readyOrders,
    notServed: into.notServed + from.notServed,
    notes: [...(into.notes ?? []), ...(from.notes ?? [])],
  };
}

const seated = (id: string, madeAt: string, table: Table, guests: number | null): Sitting => ({
  sittingId: id,
  tables: [{ tableId: table.id, name: table.name }],
  mergedSittingIds: [],
  startedAt: madeAt,
  handlerStaffId: null,
  handlerName: null,
  guests,
  bill: 'none',
  issues: [],
  state: table.state === 'free' ? 'seated' : table.state,
  needsMe: table.needsMe,
  owedPaise: null,
  waitingOrders: table.waitingOrders ?? 0,
  readyOrders: 0,
  notServed: 0,
  calls: table.calls ?? [],
  practice: table.practice === true,
});

const sameTables = (a: Sitting['tables'], b: Sitting['tables']) =>
  a.length === b.length && a.every((t) => b.some((x) => x.tableId === t.tableId));

/** Others who sit there now joined them after the record was made: it is not about those. */
const othersJoined = (party: Sitting, shown: readonly string[]) =>
  sittingsOf(party).some((id) => !shown.includes(id));

/** The floor while it is being changed, one record after the other. */
class Changing {
  readonly tables: Map<string, Table>;
  readonly sittings: Map<string, Sitting>;
  constructor(readonly floor: Floor) {
    this.tables = new Map(floor.tables.map((t) => [t.id, t]));
    this.sittings = new Map(floor.sittings.map((s) => [s.sittingId, s]));
  }

  /** The party with this id, or the one it joined. */
  find = (id: string): Sitting | undefined =>
    this.sittings.get(id) ??
    [...this.sittings.values()].find((s) => s.mergedSittingIds.includes(id));

  put(party: Sitting): void {
    this.sittings.set(party.sittingId, party);
    const { sittingId, state, needsMe, unsent = false } = party;
    for (const { tableId } of party.tables) {
      const table = this.tables.get(tableId);
      if (table) this.tables.set(tableId, { ...table, sittingId, state, needsMe, unsent });
    }
  }
  empty(tables: Sitting['tables'], unsent: boolean): void {
    for (const { tableId } of tables) {
      const table = this.tables.get(tableId);
      if (!table) continue;
      const free = { state: 'free', needsMe: false, sittingId: null } as const;
      this.tables.set(tableId, { ...table, ...free, waitingOrders: 0, calls: [], unsent });
    }
  }
  note(party: Sitting, note: string): void {
    this.put({ ...party, notes: [...(party.notes ?? []), note] });
  }

  seat(id: string, madeAt: string, { table: at, guests }: OfflineSeat, waiting: boolean): void {
    const table = this.tables.get(at.tableId);
    if (!table || this.find(id)) return;
    const there = table.sittingId === null ? undefined : this.sittings.get(table.sittingId);
    if (!there) {
      this.put({ ...seated(id, madeAt, table, guests ?? null), unsent: waiting });
      return;
    }
    // Others are there by now. The server makes them one party, and says so.
    const mergedSittingIds = [...there.mergedSittingIds, id];
    this.note({ ...there, mergedSittingIds, unsent: waiting }, REASONS['table_taken'] ?? '');
  }

  move({ sittingId, sittings, from, to }: OfflineMove, waiting: boolean): void {
    const party = this.find(sittingId);
    if (!party || sameTables(party.tables, to)) return;
    const taken = to.some(({ tableId }) => {
      const there = this.tables.get(tableId)?.sittingId;
      return there !== null && there !== party.sittingId;
    });
    const fits = sameTables(party.tables, from) && !othersJoined(party, sittings);
    if (party.sittingId !== sittingId || taken || !fits) {
      this.note({ ...party, unsent: waiting }, NO_LONGER_FITS);
      return;
    }
    this.empty(party.tables, waiting);
    const tables = to.map((t) => ({ ...t, name: this.tables.get(t.tableId)?.name ?? t.name }));
    this.put({ ...party, tables, unsent: waiting || party.unsent === true });
  }

  merge({ sittingId, into }: OfflineMerge, waiting: boolean): void {
    const [from, to] = [this.find(sittingId), this.find(into)];
    if (!from || !to || from === to) return;
    if (from.sittingId !== sittingId || to.sittingId !== into) {
      this.note({ ...from, unsent: waiting }, NO_LONGER_FITS);
      return;
    }
    this.sittings.delete(sittingId);
    const unsent = waiting || from.unsent === true || to.unsent === true;
    this.put({ ...joined(to, from), unsent });
  }

  free({ sittingId, sittings, tables }: OfflineFree, waiting: boolean): void {
    const party = this.find(sittingId);
    if (!party) return;
    const fits = sameTables(party.tables, tables) && !othersJoined(party, sittings);
    if (party.sittingId !== sittingId || !fits) {
      this.note({ ...party, unsent: waiting }, NO_LONGER_FITS);
      return;
    }
    this.sittings.delete(sittingId);
    this.empty(party.tables, waiting);
  }

  done = (): Floor => ({
    ...this.floor,
    tables: [...this.tables.values()],
    sittings: [...this.sittings.values()],
  });
}

export interface OnDevice {
  /** When the answer with this floor was asked for. */
  loadedAt: number | undefined;
  /** What this device saved, oldest first. */
  records: readonly DeviceRecord[];
  /** What the server holds or wants looked at, of any device. */
  open: readonly OpenRecord[];
}

/**
 * The floor of one answer, with what this device knows and that answer does not. A record that the
 * server took before it gave the answer is in there already. One that it holds is not done, and the
 * party says why.
 */
export function withDevice(floor: Floor, { loadedAt, records, open }: OnDevice): Floor {
  const now = new Changing(floor);
  let changed = false;
  const partyOf = (id: string, kind: string, body: unknown) => {
    const theirs = kind === KIND.seat ? id : isObject(body) ? body['sittingId'] : undefined;
    return text(theirs) ? now.find(theirs) : undefined;
  };

  for (const { id, kind, body, madeAt, state, sentAt, outcome } of records) {
    if (!isObject(body) || readable[kind]?.(body) !== true) continue;
    if (state === 'stuck') {
      const party = partyOf(id, kind, body);
      if (!party) continue;
      changed = true;
      now.note(party, `${NOT_DONE[kind] ?? ''}: the server refused it.`);
      continue;
    }
    if (state === 'sent') {
      const took = outcome?.status === 'saved' || outcome?.status === 'review';
      const isNews = loadedAt !== undefined && sentAt !== undefined && sentAt >= loadedAt;
      if (!took || !isNews) continue;
    } else if (state !== 'waiting') continue;
    changed = true;
    const waiting = state === 'waiting';
    if (kind === KIND.seat) now.seat(id, madeAt, body as OfflineSeat, waiting);
    else if (kind === KIND.move) now.move(body as OfflineMove, waiting);
    else if (kind === KIND.merge) now.merge(body as OfflineMerge, waiting);
    else now.free(body as OfflineFree, waiting);
  }

  for (const { id, kind, body, status, reason } of open) {
    // The server may keep the content to itself. This device then goes by its own copy.
    const party = partyOf(id, kind, body ?? records.find((r) => r.id === id)?.body);
    if (!party) continue;
    changed = true;
    const why = reasonText(reason, REASONS);
    const note = status === 'held' ? `${NOT_DONE[kind] ?? 'Not saved'}: ${why}` : why;
    if (!party.notes?.includes(note)) now.note(party, note);
  }
  return changed ? now.done() : floor;
}
