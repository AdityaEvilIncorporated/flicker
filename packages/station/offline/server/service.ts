import { data, type TenantSession } from '@flicker/db';
import { recordId } from '@flicker/schemas';
import { and, asc, count, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { StationEnv } from '../../src/app';
import { AppError } from '../../src/errors';
import { readJson } from '../../src/record-id';
import {
  createAccess,
  sessionOf,
  type ActiveDevice,
  type Principal,
  type StaffPrincipal,
  type StaffServiceOptions,
} from '../../staff/access';
import { APPROVAL_MINUTES } from '../../staff/approvals';
import { withPin } from '../../staff/attempts';
import { pinSchema } from '../../staff/pin';
import { APPROVABLE, can, ROLE_PERMISSIONS, roleAt } from '../../staff/roles';
import {
  MAX_BATCH_RECORDS,
  type OfflineApproval,
  type OfflineStart,
  type OfflineState,
  type SyncRecord,
  type SyncResult,
} from '../wire';
import {
  KIND_RE,
  MAX_KIND_LENGTH,
  mayAny,
  type CallsFor,
  type DockUses,
  type SyncKind,
} from './kinds';
import { createPasses, storeKey } from './pass';
import { createReceiver, DECIDE_PERMISSION, DECISIONS, isPassing } from './receive';

export interface OfflineServiceOptions extends StaffServiceOptions {
  readonly kinds?: readonly SyncKind[];
  /** Which docks this restaurant can use now. Asked on every request, like the dock switches. */
  readonly dockStates: (session: TenantSession) => Promise<DockUses>;
  /**
   * How a record's dock asks the others. `session` is the one that `dockStates` was last asked with,
   * so the switches are known without a second connection. Left out, records cannot ask.
   */
  readonly callsFor?: CallsFor;
  /** Since when ordering in the app is off, for the same `session`. Left out, it is never off. */
  readonly orderingStoppedAt?: (session: TenantSession) => Date | null;
  /** Told after records are saved, so that messages between docks leave at once. */
  readonly onSaved?: (tenantId: string) => void;
}

export interface OfflineService {
  mount(app: Hono<StationEnv>): void;
}

const LIST_LIMIT = 200;
const OPEN = ['held', 'review'] as const;

const passText = z.string().max(1000);
const syncBody = z.strictObject({
  tenantId: recordId,
  records: z
    .array(
      z.strictObject({
        id: recordId,
        kind: z.string().max(MAX_KIND_LENGTH).regex(KIND_RE),
        madeAt: z.iso.datetime(),
        pass: passText,
        approvalPass: passText.optional(),
        approvedAt: z.iso.datetime().optional(),
        fromRequest: z.literal(true).optional(),
        body: z.string(),
      }),
    )
    .min(1)
    .max(MAX_BATCH_RECORDS),
});
const approveBody = z.strictObject({
  staffId: recordId,
  pin: pinSchema,
  action: z.enum(APPROVABLE),
  recordId,
});
const decideBody = z.strictObject({ decision: z.enum(DECISIONS) });

/** Lets devices work without the internet, and takes in what they saved. See README.md. */
export function createOfflineService(options: OfflineServiceOptions): OfflineService {
  const access = createAccess(options);
  const { dataDb, now } = access;
  const passes = createPasses(options.secret);
  const kinds = new Map<string, SyncKind>();
  for (const kind of options.kinds ?? []) {
    if (kinds.has(kind.kind)) throw new Error(`Duplicate record kind: ${kind.kind}`);
    kinds.set(kind.kind, kind);
  }
  const receiver = createReceiver({
    dataDb,
    passes,
    kinds,
    now,
    dockStates: options.dockStates,
    ...(options.callsFor !== undefined ? { callsFor: options.callsFor } : {}),
    ...(options.orderingStoppedAt !== undefined
      ? { orderingStoppedAt: options.orderingStoppedAt }
      : {}),
  });
  const t = data.syncRecords;

  /** What a device sends belongs to its outlet. */
  const placeOf = ({ tenantId, outletId }: ActiveDevice): TenantSession => ({ tenantId, outletId });

  async function stateFor(device: ActiveDevice): Promise<OfflineState> {
    const { tenantId } = device;
    const docks = await options.dockStates({ tenantId });
    const { people, attention } = await dataDb.withTenant(placeOf(device), async (tx) => ({
      people: await tx
        .select()
        .from(data.staff)
        .where(
          and(
            eq(data.staff.tenantId, tenantId),
            data.staff.active,
            or(isNull(data.staff.outletId), eq(data.staff.outletId, device.outletId)),
          ),
        )
        .orderBy(asc(data.staff.name), asc(data.staff.id)),
      attention: await tx
        .select({ n: count() })
        .from(t)
        .where(and(eq(t.tenantId, tenantId), inArray(t.status, OPEN))),
    }));
    return {
      tenantId,
      deviceId: device.id,
      idleLockMinutes: device.idleLockMinutes,
      now: new Date(now()).toISOString(),
      docks: Object.fromEntries(Object.entries(docks).map(([id, use]) => [id, use === true])),
      finishes: [...kinds.values()]
        .filter((k) => k.finishes && k.dockId !== undefined && typeof docks[k.dockId] === 'object')
        .map((k) => k.kind),
      people: people.map((p) => ({
        id: p.id,
        name: p.name,
        role: p.role,
        permissions: [...ROLE_PERMISSIONS[roleAt(p)]].sort(),
        pinMark: passes.pinMark(p.id, p.pinHash),
      })),
      attention: attention[0]?.n ?? 0,
    };
  }

  function requirePin(principal: Principal): StaffPrincipal {
    if (principal.kind !== 'staff') throw new AppError('DEVICE_REQUIRED');
    return principal;
  }

  return {
    mount(app) {
      app.post('/api/offline/start', access.requireStaff(), async (c) => {
        const { tenantId, staffId, device } = requirePin(await access.resolvePrincipal(c));
        const state = await stateFor(device);
        const person = state.people.find((p) => p.id === staffId);
        if (person === undefined) throw new AppError('PIN_REQUIRED');
        const { pass, expiresAt } = passes.issue(
          { tenantId, deviceId: device.id, staffId, pinMark: person.pinMark },
          now(),
        );
        return c.json({
          ...state,
          staffId,
          pass,
          passExpiresAt: new Date(expiresAt).toISOString(),
          storeKey: storeKey(options.secret, tenantId).toString('base64url'),
        } satisfies OfflineStart);
      });

      /**
       * A manager's PIN for a record that is saved on the device first. The device alone may ask,
       * as for a PIN sign-in: whoever made the record may have signed in without the internet. The
       * log entry is written when the record arrives.
       */
      app.post('/api/offline/approve', async (c) => {
        const device = await access.requireDevice(c);
        const body = await readJson(c, approveBody);
        const { tenantId } = device;
        const approver = await withPin(access, c, device, body, async (_tx, person) => person);
        if (!can(roleAt(approver), body.action)) throw new AppError('FORBIDDEN');
        const { pass, expiresAt } = passes.issue(
          {
            tenantId,
            deviceId: device.id,
            staffId: approver.id,
            pinMark: passes.pinMark(approver.id, approver.pinHash),
            approves: { action: body.action, recordId: body.recordId.toLowerCase() },
          },
          now(),
          APPROVAL_MINUTES,
        );
        return c.json({
          staffId: approver.id,
          pass,
          expiresAt: new Date(expiresAt).toISOString(),
        } satisfies OfflineApproval);
      });

      // The device alone may ask: after the browser was closed nobody has entered a PIN yet.
      app.get('/api/offline/state', async (c) =>
        c.json(await stateFor(await access.requireDevice(c))),
      );

      app.post('/api/sync', async (c) => {
        const device = await access.requireDevice(c);
        const body = await readJson(c, syncBody);
        // The restaurant comes from the device's cookie. What the device believes is only compared,
        // so that one restaurant's records never land in another after the device changed hands.
        const { tenantId } = device;
        if (body.tenantId.toLowerCase() !== tenantId.toLowerCase()) throw new AppError('CONFLICT');
        const session = placeOf(device);
        const docks = await options.dockStates(session);

        const results: SyncResult[] = [];
        let waiting = false;
        for (const record of body.records as SyncRecord[]) {
          // In order: a payment must not arrive before its order.
          if (waiting) {
            results.push({ id: record.id, status: 'retry' });
            continue;
          }
          try {
            const result = await receiver.receive(session, device.id, record, docks);
            results.push(result);
            waiting = result.status === 'retry';
          } catch (err) {
            if (!isPassing(err) && results.length === 0) throw err;
            waiting = true;
            results.push({ id: record.id, status: 'retry' });
          }
        }
        if (results.some((r) => r.status === 'saved' || r.status === 'review')) {
          options.onSaved?.(tenantId);
        }
        return c.json({ results });
      });

      /** Managers see every open record. Others see their own, and kinds they work with. */
      app.get(
        '/api/sync/records',
        access.requireStaff(undefined, { activity: false }),
        async (c) => {
          const principal = await access.resolvePrincipal(c);
          const { tenantId, role } = principal;
          const mayDecide = can(role, DECIDE_PERMISSION);
          const mine = [...kinds.values()]
            .filter((k) => mayAny(role, k.permission) || mayAny(role, k.seenBy))
            .map((k) => k.kind);
          const visible = mayDecide
            ? undefined
            : or(
                inArray(t.kind, mine),
                ...(principal.kind === 'staff' ? [eq(t.staffId, principal.staffId)] : []),
              );
          const rows = await dataDb.withTenant(sessionOf(principal), (tx) =>
            tx
              .select()
              .from(t)
              .where(and(eq(t.tenantId, tenantId), inArray(t.status, OPEN), visible))
              .orderBy(desc(t.receivedAt), desc(t.id))
              .limit(LIST_LIMIT),
          );
          return c.json({
            mayDecide,
            records: rows.map((r) => ({
              id: r.id,
              kind: r.kind,
              status: r.status,
              reason: r.reason,
              staffId: r.staffId,
              deviceId: r.deviceId,
              madeAt: r.madeAt.toISOString(),
              receivedAt: r.receivedAt.toISOString(),
              body: r.body,
            })),
          });
        },
      );

      app.post(
        '/api/sync/records/:id/decide',
        access.requireStaff(DECIDE_PERMISSION),
        async (c) => {
          const actor = requirePin(await access.resolvePrincipal(c));
          const id = recordId.parse(c.req.param('id')).toLowerCase();
          const { decision } = await readJson(c, decideBody);
          const session = sessionOf(actor);
          const docks = await options.dockStates(session);
          const result = await receiver.decide(session, actor, id, decision, docks);
          if (result.status === 'saved' || result.status === 'review') {
            options.onSaved?.(actor.tenantId);
          }
          return c.json(result);
        },
      );
    },
  };
}
