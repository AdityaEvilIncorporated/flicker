import { data, type TenantSession } from '@flicker/db';
import { defineDock, type DockDefinition, type DockRouteDeps } from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import { recordId } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { tellScreens } from '@flicker/station/live';
import { readSettings } from '@flicker/station/settings';
import { getPrincipal, requirePermission, type Principal } from '@flicker/station/staff';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import * as t from '../db/schema';
import { staffManifest } from '../manifest';
import { addDays, minutesOf } from '../rules';
import { staffOffer } from './calls';
import { CODE_MS, keyOf, makeCode } from './codes';
import {
  addEntry,
  addFromFile,
  changesOf,
  check,
  entriesOf,
  findEntry,
  fixEntry,
  isPoint,
  openEntries,
  removeEntry,
} from './entries';
import {
  addInput,
  checkBody,
  dayQuery,
  FILE_BYTES,
  fileInput,
  fixInput,
  monthQuery,
  pointInput,
  removeInput,
  shiftChange,
  shiftInput,
  tipsInput,
  weekInput,
} from './input';
import {
  addShift,
  changeShift,
  copyWeek,
  planned,
  published,
  publishWeek,
  shiftsOf,
} from './roster';
import { people, peopleHere, Refused, refuse, type Act } from './store';
import { saveTips, tipsOf, workedOn } from './tips';
import { entryView, mine, whoIsHere } from './views';

export { staffSyncKinds } from './offline';

/** Turning the dock off names this many people and counts the rest. */
const OPEN_LISTED = 50;
type Ctx = Context<StationEnv>;

function param(c: Ctx, name: string): string {
  const parsed = recordId.safeParse(c.req.param(name));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data.toLowerCase();
}
function query<S extends z.ZodType>(c: Ctx, schema: S): z.output<S> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw new AppError('VALIDATION_FAILED');
  return parsed.data;
}
function principalOf(c: Ctx): Principal {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  return principal;
}
function changeIdOf(c: Ctx): string {
  const id = c.get('recordId');
  if (id === undefined) throw new AppError('RECORD_ID_REQUIRED');
  return id.toLowerCase();
}

/** A device at the outlet of this session. At none: any device. */
const isHere = ({ outletId }: TenantSession) =>
  outletId === undefined ? undefined : eq(data.devices.outletId, outletId);

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  const mayManage = requirePermission('staff.manage');

  /** One change in one transaction. What was refused is answered with the reason. */
  async function change(c: Ctx, work: (act: Act) => Promise<object>): Promise<Response> {
    const session = deps.getSession(c);
    const principal = principalOf(c);
    const changeId = changeIdOf(c);
    const mayBegin = deps.readOnlySince(c) === null;
    try {
      const answer = await deps.dataDb.withTenant(session, (tx) =>
        work({
          ...{ tx, session, changeId, at: now(), mayBegin, offline: false },
          staffId: principal.kind === 'staff' ? principal.staffId : null,
          deviceId: principal.kind === 'staff' ? principal.device.id : null,
          log: (activity) => recordActivity(tx, principal, activity),
        }),
      );
      tellScreens(session, staffManifest, changeId);
      return c.json(answer);
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }
  const read = async (
    c: Ctx,
    work: (act: Pick<Act, 'tx' | 'session' | 'at'>) => Promise<object>,
  ): Promise<Response> => {
    const session = deps.getSession(c);
    return c.json(await deps.dataDb.withTenant(session, (tx) => work({ tx, session, at: now() })));
  };

  // For everyone on the staff, about themselves only.
  app.get('/mine', async (c) => {
    const who = principalOf(c);
    // An owner signed in by email is nobody on the staff list.
    if (who.kind !== 'staff') return c.json({ person: false });
    const { staffId, device } = who;
    // Their own hours and shifts, at every outlet.
    const session = { tenantId: deps.getSession(c).tenantId };
    const own = await deps.dataDb.withTenant(session, (tx) =>
      mine(tx, session, { staffId, deviceId: device.id }, now()),
    );
    return c.json({ person: true, ...own });
  });
  app.post('/checks', async (c) => {
    const body = await readJson(c, checkBody);
    return change(c, async (act) => ({ entry: entryView((await check(act, body)).entry) }));
  });

  app.get('/here', mayManage, (c) => read(c, ({ tx, session, at }) => whoIsHere(tx, session, at)));
  app.get('/people', mayManage, (c) =>
    read(c, async ({ tx, session }) => ({ people: await peopleHere(tx, session) })),
  );
  app.get('/days', mayManage, (c) => {
    const { day } = query(c, dayQuery);
    return read(c, async ({ tx, session }) => {
      const entries = await entriesOf(tx, session, { fromDay: day, toDay: day });
      const who = await people(
        tx,
        session,
        entries.map((one) => one.staffId),
      );
      return { entries: entries.map(entryView), people: who };
    });
  });
  app.get('/hours', mayManage, (c) => {
    const { month } = query(c, monthQuery);
    return read(c, async ({ tx, session }) => {
      const sums = new Map<string, { minutes: number; days: Set<string>; open: number }>();
      const days = { fromDay: `${month}-01`, toDay: addDays(`${month}-28`, 3) };
      for (const one of await entriesOf(tx, session, days)) {
        if (!one.day.startsWith(month)) continue;
        const so = sums.get(one.staffId) ?? { minutes: 0, days: new Set(), open: 0 };
        so.minutes += minutesOf(one.inAt, one.outAt);
        so.days.add(one.day);
        if (one.outAt === null) so.open += 1;
        sums.set(one.staffId, so);
      }
      const who = await people(tx, session, [...sums.keys()]);
      const hours = who.map(({ id, name }) => {
        const so = sums.get(id);
        const [minutes, open] = [so?.minutes ?? 0, so?.open ?? 0];
        return { staffId: id, name, minutes, days: so?.days.size ?? 0, open };
      });
      return { hours };
    });
  });

  app.get('/entries/:id', mayManage, (c) => {
    const id = param(c, 'id');
    return read(c, async ({ tx, session }) => {
      const entry = await findEntry(tx, session, id);
      if (entry === undefined) throw new AppError('NOT_FOUND');
      const changes = await changesOf(tx, session, id);
      const ids = [entry.staffId, ...changes.map((one) => one.byStaffId)];
      return {
        entry: entryView(entry),
        changes: changes.map((one) => ({
          ...{ id: one.id, kind: one.kind, how: one.how, reason: one.reason },
          ...{ by: one.byStaffId, madeOffline: one.madeOffline, at: one.at.toISOString() },
          ...{ inAt: one.inAt.toISOString(), outAt: one.outAt?.toISOString() ?? null },
        })),
        people: await people(tx, session, ids),
      };
    });
  });
  app.post('/entries', mayManage, async (c) => {
    const input = await readJson(c, addInput);
    return change(c, async (act) => ({ entry: entryView((await addEntry(act, input)).entry) }));
  });
  app.post('/entries/:id/fix', mayManage, async (c) => {
    const entryId = param(c, 'id');
    const input = await readJson(c, fixInput);
    return change(c, async (act) => ({
      entry: entryView((await fixEntry(act, { entryId, ...input })).entry),
    }));
  });
  app.post('/entries/:id/remove', mayManage, async (c) => {
    const entryId = param(c, 'id');
    const input = await readJson(c, removeInput);
    return change(c, async (act) => ({
      entry: entryView((await removeEntry(act, { entryId, ...input })).entry),
    }));
  });

  app.get('/file-names', mayManage, (c) =>
    read(c, async ({ tx, session }) => {
      const f = t.fileNames;
      const names = await tx
        .select({ fileName: f.fileName, staffId: f.staffId })
        .from(f)
        .where(eq(f.tenantId, session.tenantId));
      const known = await peopleHere(tx, session);
      // A name that stands for somebody of another outlet is not theirs to see.
      const ids = new Set(known.map((one) => one.id));
      return { names: names.filter((one) => ids.has(one.staffId)), people: known };
    }),
  );
  app.post('/file', mayManage, async (c) => {
    const { rows, names } = await readJson(c, fileInput, FILE_BYTES);
    return change(c, (act) => addFromFile(act, rows, names));
  });

  app.get('/roster', mayManage, (c) => {
    const { week } = query(c, weekInput);
    return read(c, async ({ tx, session, at }) => {
      const shifts = await shiftsOf(tx, session, { fromDay: week, toDay: addDays(week, 6) });
      const named = new Set(shifts.map((one) => one.staffId));
      const plain = (hours: ReturnType<typeof planned>) =>
        hours ? { from: hours.from, to: hours.to } : null;
      return {
        today: businessDate(at),
        people: (await peopleHere(tx, session, named)).filter((p) => p.active || named.has(p.id)),
        shifts: shifts.map((one) => ({
          ...{ id: one.id, staffId: one.staffId, day: one.day },
          ...{ hours: plain(planned(one)), published: plain(published(one)) },
        })),
      };
    });
  });
  app.post('/roster/shifts', mayManage, async (c) => {
    const input = await readJson(c, shiftInput);
    return change(c, async (act) => {
      await addShift(act, input);
      return { ok: true };
    });
  });
  app.post('/roster/shifts/:id', mayManage, async (c) => {
    const id = param(c, 'id');
    const { hours } = await readJson(c, shiftChange);
    return change(c, async (act) => {
      await changeShift(act, id, hours);
      return { ok: true };
    });
  });
  app.post('/roster/copy', mayManage, async (c) => {
    const { week } = await readJson(c, weekInput);
    return change(c, async (act) => ({ copied: await copyWeek(act, week) }));
  });
  app.post('/roster/publish', mayManage, async (c) => {
    const { week } = await readJson(c, weekInput);
    return change(c, async (act) => {
      await publishWeek(act, week);
      return { ok: true };
    });
  });

  app.get('/tips', mayManage, (c) => {
    const { day } = query(c, dayQuery);
    return read(c, async ({ tx, session }) => {
      const tip = await tipsOf(tx, session, day);
      const worked = await workedOn(tx, session, day);
      const there = new Set([...worked.keys(), ...(tip?.shares ?? []).map((x) => x.staffId)]);
      return {
        tip: tip
          ? {
              ...{ id: tip.id, upiPaise: tip.upiPaise, cashPaise: tip.cashPaise, way: tip.way },
              shares: tip.shares.map(({ staffId, amountPaise }) => ({ staffId, amountPaise })),
            }
          : null,
        people: (await peopleHere(tx, session, there))
          .filter((p) => p.active || there.has(p.id))
          .map(({ id, name }) => ({ id, name, ...(worked.get(id) ?? { minutes: null, open: 0 }) })),
      };
    });
  });
  app.post('/tips', mayManage, async (c) => {
    const input = await readJson(c, tipsInput);
    return change(c, async (act) => {
      await saveTips(act, input);
      return { ok: true };
    });
  });

  app.get('/points', mayManage, (c) =>
    read(c, async ({ tx, session }) => {
      const { devices } = data;
      const p = t.points;
      const rows = await tx
        .select({ id: devices.id, name: devices.name, isOn: p.isOn })
        .from(devices)
        .leftJoin(p, and(eq(p.tenantId, devices.tenantId), eq(p.id, devices.id)))
        .where(
          and(eq(devices.tenantId, session.tenantId), isNull(devices.revokedAt), isHere(session)),
        )
        .orderBy(asc(devices.name), asc(devices.id));
      const { printedCode } = await readSettings(tx, session, staffManifest);
      const points = rows.map(({ id, name, isOn }) => ({ id, name, isOn: isOn === true }));
      return { points, printedCode };
    }),
  );
  app.post('/points/:id', mayManage, async (c) => {
    const id = param(c, 'id');
    const { isOn } = await readJson(c, pointInput);
    return change(c, async ({ tx, session, at, log }) => {
      const { devices } = data;
      const [device] = await tx
        .select({ id: devices.id })
        .from(devices)
        .where(
          and(
            eq(devices.tenantId, session.tenantId),
            eq(devices.id, id),
            isNull(devices.revokedAt),
            isHere(session),
          ),
        );
      if (device === undefined) refuse('not_found');
      if ((await isPoint(tx, session, id)) !== isOn) {
        const values = { isOn, changedAt: at };
        await tx
          .insert(t.points)
          .values({ tenantId: session.tenantId, id, ...values })
          .onConflictDoUpdate({ target: [t.points.tenantId, t.points.id], set: values });
        await log({ action: `attendance.point_${isOn ? 'on' : 'off'}`, recordId: id });
      }
      return { ok: true };
    });
  });
  /** The weaker code for a day, to print. Each outlet has its own. */
  app.get('/printed', mayManage, (c) =>
    read(c, async ({ tx, session, at }) => {
      if (!(await readSettings(tx, session, staffManifest)).printedCode) {
        throw new AppError('FORBIDDEN');
      }
      const o = data.outlets;
      const outlets = await tx
        .select({ id: o.id, name: o.name })
        .from(o)
        .where(
          and(
            ...[eq(o.tenantId, session.tenantId), isNull(o.closedAt)],
            session.outletId === undefined ? undefined : eq(o.id, session.outletId),
          ),
        )
        .orderBy(asc(o.createdAt), asc(o.id));
      const key = await keyOf(tx, session);
      return {
        day: businessDate(at),
        codes: outlets.map(({ id, name }) => ({ name, code: makeCode(key, 'printed', id, at) })),
      };
    }),
  );
}

/** Tests give their own clock. */
export function createStaffDock({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}): DockDefinition {
  return defineDock({
    manifest: staffManifest,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now),
    /** The code on a locked device that stands in the restaurant. Any other device gets none. */
    registerDeviceRoutes: (app, deps) =>
      app.get('/code', async (c) => {
        const session = deps.getSession(c);
        const at = now();
        const code = await deps.dataDb.withTenant(session, async (tx) =>
          (await isPoint(tx, session, deps.getDeviceId(c)))
            ? makeCode(await keyOf(tx, session), 'code', deps.getOutletId(c), at)
            : null,
        );
        return c.json({ code, changesInMs: CODE_MS - (at.getTime() % CODE_MS) });
      }),
    offers: staffOffer,
    largerBodies: [{ path: '/file', maxBytes: FILE_BYTES }],
    whenReadOnly: {
      // Whoever is here can still check out, and mistakes can be put right. `check` refuses a check-in.
      finishes: ['POST /checks', 'POST /entries/:id/fix', 'POST /entries/:id/remove'],
    },
    async openItems({ session, dataDb }) {
      return dataDb.withTenant(session, async (tx) => {
        const open = await openEntries(tx, session);
        const newest = open.toReversed().slice(0, OPEN_LISTED);
        const who = new Map(
          (
            await people(
              tx,
              session,
              newest.map((one) => one.staffId),
            )
          ).map((p) => [p.id, p.name]),
        );
        return {
          items: newest.map((one) => ({
            ...{ kind: 'entry', id: one.id },
            label: `${who.get(one.staffId) ?? 'Somebody'} has not checked out`,
          })),
          total: open.length,
        };
      });
    },
  });
}

export const staffDock = createStaffDock();
