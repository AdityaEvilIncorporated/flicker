import { deflateSync } from 'fflate';
import { MAX_RECORD_BYTES, PASS_VERSION, PROOF_VERSION, proofText, type SyncRecord } from '../wire';
import type { Approval, SignedInPerson } from './client';
import { OfflineError } from './errors';
import { inflateWithin } from './inflate';
import { openBytes, sealBytes, unseal, type Sealed } from './seal';
import { ask, type DeviceRow, type OutboxRow, type Store, type Stores } from './store';

/** Both ways, because either clock may be the wrong one. Sent records stay on a device for longer. */
const CODE_MS = 12 * 60 * 60_000;
export const MAX_HANDOFF_RECORDS = 50;
/** Much more than fits in the codes. Stops a small code from growing without end. */
const MAX_OPENED_BYTES = 400_000;
const USE = 'qr/v1';

export interface SealedRecord extends SyncRecord {
  readonly staffId: string;
}

export interface HandoffRecord {
  readonly id: string;
  readonly kind: string;
  readonly madeAt: string;
  readonly staffId: string;
  readonly body: unknown;
  /** This device has it already. Taking it in again changes nothing. */
  readonly here: boolean;
  /** As it was made, and unchanged on its way to the server. */
  readonly record: SealedRecord;
}
export interface Handoff {
  readonly from: { readonly staffId: string; readonly name: string };
  readonly sentAt: string;
  readonly records: readonly HandoffRecord[];
}
export interface TakeIn {
  readonly record: SealedRecord;
  /** What this record needs a manager for, if anything. */
  readonly action?: string;
  /** Not needed when the person who takes it in may do this alone. */
  readonly approval?: Approval;
}

interface Contents {
  readonly from: Handoff['from'];
  readonly sentAt: number;
  readonly records: readonly SealedRecord[];
}

interface HandoffOptions {
  readonly store: Store;
  readonly device: () => Promise<DeviceRow>;
  readonly readyFor: (kinds: readonly string[]) => Promise<{
    readonly row: DeviceRow;
    readonly who: SignedInPerson & { readonly pass: string };
    readonly nowMs: number;
  }>;
  readonly sameDevice: (stores: Stores, expected: DeviceRow) => Promise<DeviceRow>;
  readonly sealFor: (row: DeviceRow, where: string, value: unknown) => Promise<Sealed>;
  readonly write: <T>(work: (stores: Stores) => Promise<T>) => Promise<T>;
  readonly timeOn: (row: DeviceRow) => number;
}

const utf8 = new TextEncoder();
const placeOf = (tenantId: string, id: string) => `${tenantId}/outbox/${id}`;

/** Replaces a pass, which is good for any record, with a proof that is good for this one only. */
async function proofFor(record: SealedRecord): Promise<string> {
  const [version, claims, signature] = record.pass.split('.');
  // Taken in from another device: it carries its proof already.
  if (version !== PASS_VERSION || claims === undefined || signature === undefined) {
    return record.pass;
  }
  const key = await crypto.subtle.importKey(
    'raw',
    utf8.encode(signature),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8.encode(proofText(record))));
  const text = btoa(String.fromCharCode(...mac));
  const proof = text.replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  return `${PROOF_VERSION}.${claims}.${proof}`;
}

/** The part of the offline client that passes records from one device to another. */
export function createHandoffs(options: HandoffOptions) {
  const { store, device, readyFor, sameDevice, sealFor, write, timeOn } = options;

  /** The rows this device has for these records, with what is in them. */
  async function readRows(row: DeviceRow, ids: readonly string[]) {
    const { tenantId } = row;
    const rows = await store.run('readonly', async (stores) => {
      const found: OutboxRow[] = [];
      for (const id of ids) {
        const one = await ask<OutboxRow | undefined>(
          stores.outbox.index('record').get([tenantId, id]),
        );
        if (one !== undefined) found.push(one);
      }
      return found;
    });
    rows.sort((a, b) => a.seq - b.seq);
    const out = new Map<string, SealedRecord>();
    for (const { id, sealed } of rows) {
      const record = await unseal<SealedRecord>(row.keys, placeOf(tenantId, id), sealed);
      if (record === undefined) throw new OfflineError('CODE_UNREADABLE');
      out.set(id, record);
    }
    return out;
  }

  const isSame = (a: SealedRecord, b: SealedRecord) => proofText(a) === proofText(b);

  /** Which of these are here. Fails when an id is here with something else in it. */
  async function alreadyHere(row: DeviceRow, records: readonly SealedRecord[]) {
    const rows = await readRows(
      row,
      records.map((r) => r.id),
    );
    for (const record of records) {
      const mine = rows.get(record.id);
      if (mine !== undefined && !isSame(mine, record)) throw new OfflineError('ID_IN_USE');
    }
    return rows;
  }

  return {
    /** Seals these records, in the order they were made, for the restaurant's other devices. */
    async handOver(ids: readonly string[]): Promise<Uint8Array> {
      const { row, who, nowMs } = await readyFor([]);
      const wanted = new Set(ids.map((id) => id.toLowerCase()));
      if (wanted.size === 0 || wanted.size > MAX_HANDOFF_RECORDS) {
        throw new OfflineError('TOO_LARGE');
      }
      const rows = await readRows(row, [...wanted]);
      if (rows.size !== wanted.size) throw new Error('No such record on this device');
      const records: SealedRecord[] = [];
      for (const record of rows.values()) {
        const { id, kind, madeAt, body, staffId, fromRequest } = record;
        records.push({
          ...{ id, kind, madeAt, body, staffId },
          ...(fromRequest === true ? { fromRequest } : {}),
          // Without any approval: whoever takes it in gets a new one.
          pass: await proofFor(record),
        });
      }
      const { staffId, name } = who;
      const contents: Contents = { from: { staffId, name }, sentAt: nowMs, records };
      const packed = deflateSync(utf8.encode(JSON.stringify(contents)), { level: 9 });
      const key = row.keys[row.keyId];
      if (key === undefined) throw new OfflineError('NOT_SET_UP');
      return sealBytes(key, row.keyId, `${row.tenantId}/${USE}`, packed);
    },

    /** Opens what another device of this restaurant sealed. Saves nothing. */
    async open(sealed: Uint8Array): Promise<Handoff> {
      const row = await device();
      const packed = await openBytes(row.keys, `${row.tenantId}/${USE}`, sealed);
      if (packed === undefined) throw new OfflineError('NOT_THIS_RESTAURANT');
      let contents: Contents;
      const bodies: unknown[] = [];
      try {
        const text = new TextDecoder().decode(inflateWithin(packed, MAX_OPENED_BYTES));
        contents = JSON.parse(text) as Contents;
        for (const record of contents.records) bodies.push(JSON.parse(record.body));
      } catch {
        throw new OfflineError('CODE_UNREADABLE');
      }
      const { from, sentAt, records } = contents;
      if (Math.abs(timeOn(row) - sentAt) > CODE_MS) throw new OfflineError('CODE_TOO_OLD');
      const here = await alreadyHere(row, records);
      return {
        from,
        sentAt: new Date(sentAt).toISOString(),
        records: records.map((record, n) => ({
          id: record.id,
          kind: record.kind,
          madeAt: record.madeAt,
          staffId: record.staffId,
          body: bodies[n],
          here: here.has(record.id),
          record,
        })),
      };
    },

    /** Saves the ones that are new here, all or none. Answers with their ids. */
    async takeIn(items: readonly TakeIn[]): Promise<readonly string[]> {
      const { row, who, nowMs } = await readyFor(items.map((i) => i.record.kind));
      const { tenantId } = row;
      const here = await alreadyHere(
        row,
        items.map((i) => i.record),
      );
      const rows: Omit<OutboxRow, 'seq'>[] = [];
      for (const { record, action, approval } of items) {
        const { id } = record;
        if (here.has(id)) continue;
        let approved = {};
        if (action !== undefined) {
          const approvedAt = new Date(nowMs).toISOString();
          if (who.permissions.includes(action)) approved = { approvalPass: who.pass, approvedAt };
          else if (approval?.recordId !== id || approval.action !== action) {
            throw new OfflineError('APPROVAL_NEEDED');
          } else if (approval.expiresAt < nowMs) throw new OfflineError('APPROVAL_EXPIRED');
          else approved = { approvalPass: approval.pass, approvedAt };
        }
        const kept: SealedRecord = { ...record, ...approved };
        if (utf8.encode(JSON.stringify(kept)).byteLength > MAX_RECORD_BYTES) {
          throw new OfflineError('TOO_LARGE');
        }
        const sealed = await sealFor(row, placeOf(tenantId, id), kept);
        rows.push({ tenantId, id, state: 'waiting', sealed, received: true });
      }
      return write(async (stores) => {
        const latest = await sameDevice(stores, row);
        const added: string[] = [];
        for (const next of rows) {
          // Another tab may have taken in the same code since we looked.
          const key = [tenantId, next.id];
          if ((await ask(stores.outbox.index('record').getKey(key))) !== undefined) continue;
          await ask(stores.outbox.add(next));
          added.push(next.id);
        }
        const latestMs = Math.max(latest.latestMs, nowMs);
        await ask(stores.device.put({ ...latest, latestMs }, 'this'));
        return added;
      });
    },
  };
}
