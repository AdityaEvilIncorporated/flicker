// Runs in both server and browser. Keep it free of Node imports and heavy dependencies.

/** Valid dock id slug, matching `dockManifestSchema`. */
export const DOCK_ID_RE = /^[a-z][a-z0-9-]{0,62}$/;

/** Valid UUID record or visit id. */
export const RECORD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Tells open screens what changed, never what it says: ids only. The screen then asks for the
 * record itself, so the usual rights apply to what it sees.
 */
export type LiveNotice =
  | { readonly kind: 'record'; readonly dockId: string; readonly recordId: string }
  /** A dock was switched on, off or stopped. */
  | { readonly kind: 'switches' }
  | { readonly kind: 'settings'; readonly dockId: string };

export type RecordLiveNotice = Extract<LiveNotice, { readonly kind: 'record' }>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Validates and normalizes a live notice so only known id fields pass. */
export function parseLiveNotice(value: unknown): LiveNotice | undefined {
  if (!isPlainObject(value)) return undefined;
  const keys = Object.keys(value);
  const kind = value['kind'];
  if (kind === 'switches') {
    return keys.length === 1 ? { kind: 'switches' } : undefined;
  }
  if (kind === 'settings') {
    const dockId = value['dockId'];
    if (keys.length !== 2 || typeof dockId !== 'string' || !DOCK_ID_RE.test(dockId)) {
      return undefined;
    }
    return { kind: 'settings', dockId };
  }
  if (kind === 'record') {
    const dockId = value['dockId'];
    const recordId = value['recordId'];
    if (
      keys.length !== 3 ||
      typeof dockId !== 'string' ||
      !DOCK_ID_RE.test(dockId) ||
      typeof recordId !== 'string' ||
      !RECORD_ID_RE.test(recordId)
    ) {
      return undefined;
    }
    return { kind: 'record', dockId, recordId: recordId.toLowerCase() };
  }
  return undefined;
}

/** Throws a safe static message if `value` is not a strict ids-only live notice. */
export function assertLiveNotice(value: unknown): LiveNotice {
  const parsed = parseLiveNotice(value);
  if (parsed === undefined) throw new Error('Invalid live notice: ids only');
  return parsed;
}

/** Throws a safe static message if `value` is not a strict ids-only record notice. */
export function assertRecordNotice(value: unknown): RecordLiveNotice {
  const parsed = assertLiveNotice(value);
  if (parsed.kind !== 'record') throw new Error('Invalid visit live notice: record ids only');
  return parsed;
}

/** Validates and lowercases a UUID id without echoing bad input in errors. */
export function parseLiveId(value: string): string {
  if (typeof value !== 'string' || !RECORD_ID_RE.test(value)) {
    throw new Error('Invalid live id: uuid required');
  }
  return value.toLowerCase();
}
