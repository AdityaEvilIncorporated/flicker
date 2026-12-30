// What a device and the server say to each other. Shared by both, so it imports nothing.

/** How long a device works without the internet: its feature list, and each person's PIN on it. */
export const OFFLINE_DAYS = 14;
/** One record as sent, in bytes. A few fit in the server's 64 KiB request limit. */
export const MAX_RECORD_BYTES = 40_000;
export const MAX_BATCH_BYTES = 56_000;
export const MAX_BATCH_RECORDS = 25;

/** Never changed once it is saved on the device, so sending it twice is recognised. */
export interface SyncRecord {
  readonly id: string;
  /** Such as `orders.order.add`. A dock's kinds start with its id. */
  readonly kind: string;
  /** Server time as the device knows it. */
  readonly madeAt: string;
  /** Proves whose PIN was entered on which device. */
  readonly pass: string;
  /** The pass of the manager whose PIN allowed this. */
  readonly approvalPass?: string;
  /** When that PIN was entered, if that was later: on the device that took the record in by QR. */
  readonly approvedAt?: string;
  /** Staff accepted a diner's code. The id is the diner's, so two people may have accepted it. */
  readonly fromRequest?: true;
  /** JSON text, kept as text so that both sides compare exactly the same bytes. */
  readonly body: string;
}

/** What the proof below covers. Both sides must build exactly the same text. */
export const proofText = (r: Pick<SyncRecord, 'id' | 'kind' | 'madeAt' | 'body'>) =>
  JSON.stringify([r.id, r.kind, r.madeAt, r.body]);

/**
 * A pass is good for any record, so it never leaves its device in a QR code. A record handed to
 * another device carries this instead: the pass without its signature, and a proof for this one
 * record made with that signature. `r1.<claims>.<proof>`, from `v1.<claims>.<signature>`.
 */
export const PROOF_VERSION = 'r1';
export const PASS_VERSION = 'v1';

/**
 * saved: done. review: done, and staff should look at it. held: safe on the server, not applied
 * until a manager decides. dismissed: a manager decided against it.
 */
export type StoredStatus = 'saved' | 'review' | 'held' | 'dismissed';

export interface SyncResult {
  readonly id: string;
  /**
   * retry: not stored, send it again. refused: this id is already used for something else, or the
   * record belongs to another restaurant. The device keeps both.
   */
  readonly status: StoredStatus | 'retry' | 'refused';
  readonly reason?: string;
}

export interface OfflinePerson {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly permissions: readonly string[];
  /** Changes with the PIN, and says nothing about it. */
  readonly pinMark: string;
}

/** `GET /api/offline/state`: what a device keeps for working without the internet. */
export interface OfflineState {
  readonly tenantId: string;
  readonly deviceId: string;
  readonly idleLockMinutes: number;
  /** Server time, so that a device with a wrong clock still writes the right one. */
  readonly now: string;
  /** Whether each dock takes new work now. */
  readonly docks: Readonly<Record<string, boolean>>;
  /** Kinds of a read-only dock that it still takes, because they only finish something open. */
  readonly finishes?: readonly string[];
  readonly people: readonly OfflinePerson[];
  /** Records of this restaurant that wait for a decision by staff. */
  readonly attention: number;
}

/** `POST /api/offline/start`: asked for right after a PIN sign-in. */
export interface OfflineStart extends OfflineState {
  readonly staffId: string;
  readonly pass: string;
  readonly passExpiresAt: string;
  /** Opens this restaurant's records on the device. The same for each of its devices. */
  readonly storeKey: string;
}

/** `POST /api/offline/approve`: the server checked a manager's PIN. */
export interface OfflineApproval {
  readonly staffId: string;
  /** Only for this action on this record. The record must be made before `expiresAt`. */
  readonly pass: string;
  readonly expiresAt: string;
}
