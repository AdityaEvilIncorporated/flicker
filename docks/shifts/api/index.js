import { defineDock, toPage } from '@flicker/dock-sdk';
import { billingCalls, ordersCalls, paymentsCalls, recordId, tablesCalls, } from '@flicker/schemas';
import { AppError, readJson } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { tellScreens } from '@flicker/station/live';
import { readSettings } from '@flicker/station/settings';
import { can, getPrincipal, requirePermission, useApproval, } from '@flicker/station/staff';
import { and, count, desc, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { shiftsManifest } from '../manifest';
import { shiftsOffer } from './calls';
import { closeShift, giveReason, moveCash, openShift, takeHandover, undoHandover, undoMove, } from './changes';
import { findQuiet, findUnpaid } from './checks';
import { closeInput, eventInput, eventsInput, handoverInput, listInput, moveInput, openBody, reasonInput, undoInput, } from './input';
import { catchUp, holders } from './ledger';
import { findShift, lastClosed, namesOf, openShiftAt, Refused, refuse, } from './store';
import { toRow, viewOf } from './views';
export { shiftsSyncKinds } from './offline';
/** Turning the dock off names this many shifts and counts the rest. */
const OPEN_LISTED = 50;
function param(c, name) {
    const parsed = recordId.safeParse(c.req.param(name));
    if (!parsed.success)
        throw new AppError('INVALID_RECORD_ID');
    return parsed.data.toLowerCase();
}
function query(c, schema) {
    const parsed = schema.safeParse(c.req.query());
    if (!parsed.success)
        throw new AppError('VALIDATION_FAILED');
    return parsed.data;
}
function principalOf(c) {
    const principal = getPrincipal(c);
    if (principal === undefined)
        throw new AppError('UNAUTHORIZED');
    return principal;
}
function changeIdOf(c) {
    const id = c.get('recordId');
    if (id === undefined)
        throw new AppError('RECORD_ID_REQUIRED');
    return id.toLowerCase();
}
const staffOf = (p) => (p.kind === 'staff' ? p.staffId : null);
const deviceOf = (p) => (p.kind === 'staff' ? p.device.id : null);
const approveBy = (principal, tx, at) => async ({ approvalId, ...about }) => {
    if (can(principal.role, about.action))
        return null;
    const needed = { action: about.action, amountPaise: about.amountPaise };
    if (approvalId === null || principal.kind !== 'staff')
        refuse('needs_approval', needed);
    try {
        return (await useApproval(tx, principal, { approvalId, ...about }, at)).approvedBy;
    }
    catch (err) {
        if (err instanceof AppError && err.code === 'APPROVAL_REQUIRED') {
            refuse('needs_approval', needed);
        }
        throw err;
    }
};
function registerRoutes(app, deps, now) {
    const mayManage = requirePermission('shifts.manage');
    const mayReport = requirePermission('reports.view');
    const mayCollect = requirePermission('payments.collect');
    const paymentsFor = (c, tx) => deps.callDock(c, 'payments', paymentsCalls, tx);
    /** Everyone who may see a shift at all, with what this person may see of it. */
    const seesSums = (principal) => can(principal.role, 'reports.view');
    async function change(c, work) {
        const session = deps.getSession(c);
        const principal = principalOf(c);
        const changeId = changeIdOf(c);
        try {
            const { shift, repeat } = await deps.dataDb.withTenant(session, async (tx) => {
                const at = now();
                const done = await work({
                    ...{ tx, session, changeId, at },
                    payments: paymentsFor(c, tx),
                    staffId: staffOf(principal),
                    deviceId: deviceOf(principal),
                    isManager: can(principal.role, 'cash.adjust'),
                    offline: false,
                    approve: approveBy(principal, tx, at),
                    log: (activity, approvedBy) => recordActivity(tx, principal, {
                        ...activity,
                        ...(approvedBy !== null ? { approvedBy } : {}),
                    }),
                });
                const view = await viewOf(tx, session, done.shift, seesSums(principal));
                return { shift: view, repeat: done.repeat };
            });
            if (repeat)
                c.header('X-Idempotent-Replay', 'true');
            else
                tellScreens(session, shiftsManifest, shift.id);
            return c.json({ shift });
        }
        catch (err) {
            if (err instanceof Refused)
                return c.json({ refusal: err.refusal }, 409);
            throw err;
        }
    }
    app.post('/shifts', mayManage, async (c) => {
        const input = await readJson(c, openBody);
        return change(c, (act) => openShift(act, input));
    });
    app.post('/shifts/:id/moves', mayManage, async (c) => {
        const shiftId = param(c, 'id');
        const input = await readJson(c, moveInput);
        return change(c, (act) => moveCash(act, { shiftId, ...input }));
    });
    app.post('/moves/:id/undo', mayManage, async (c) => {
        const moveId = param(c, 'id');
        const { approvalId } = await readJson(c, undoInput);
        return change(c, (act) => undoMove(act, { moveId, approvalId }));
    });
    app.post('/shifts/:id/handovers', mayManage, async (c) => {
        const shiftId = param(c, 'id');
        const input = await readJson(c, handoverInput);
        return change(c, (act) => takeHandover(act, { shiftId, ...input }));
    });
    app.post('/handovers/:id/undo', mayManage, async (c) => {
        const handoverId = param(c, 'id');
        const { approvalId } = await readJson(c, undoInput);
        return change(c, (act) => undoHandover(act, { handoverId, approvalId }));
    });
    app.post('/shifts/:id/close', mayManage, async (c) => {
        const shiftId = param(c, 'id');
        const input = await readJson(c, closeInput);
        return change(c, (act) => closeShift(act, { shiftId, ...input }));
    });
    app.post('/shifts/:id/reason', mayManage, async (c) => {
        const shiftId = param(c, 'id');
        const { reason } = await readJson(c, reasonInput);
        return change(c, (act) => giveReason(act, { shiftId, reason }));
    });
    /** Brings the account of the cash up to now, then reads. */
    const withAccount = (c, read) => {
        const session = deps.getSession(c);
        return deps.dataDb.withTenant(session, async (tx) => {
            const work = { tx, session, payments: paymentsFor(c, tx) };
            return read(work, await catchUp(work));
        });
    };
    /** The drawer at this device, the others that are open, and who has cash on them. */
    app.get('/now', mayManage, async (c) => {
        const principal = principalOf(c);
        const deviceId = deviceOf(principal);
        const answer = await withAccount(c, async (work, account) => {
            const { tx, session, payments } = work;
            const s = t.shifts;
            const shift = deviceId === null ? undefined : await openShiftAt(tx, session, deviceId);
            const last = deviceId === null ? undefined : await lastClosed(tx, session, deviceId);
            const open = await tx
                .select()
                .from(s)
                .where(and(eq(s.tenantId, session.tenantId), isNull(s.closedAt)))
                .orderBy(desc(s.openedAt));
            const others = open.filter((one) => one.id !== shift?.id);
            const held = account ? await holders(tx, session, account.countingSince) : [];
            const settings = await readSettings(tx, session, shiftsManifest);
            const knowsSales = account?.knowsSales ?? (await payments.isTakingPayments({})).ok;
            const people = await namesOf(tx, session, [
                ...others.map((one) => one.openedBy),
                ...held.map((one) => one.staffId),
            ]);
            return {
                shift: shift ? await viewOf(tx, session, shift, seesSums(principal)) : null,
                last: last ? toRow(last) : null,
                others: others.map(toRow),
                holders: held,
                knowsSales,
                limitRupees: settings.pettyCashLimit,
                people,
            };
        });
        return c.json(answer);
    });
    /** What to look at before the drawer is closed. Nothing of it stops anybody. */
    app.get('/shifts/:id/checks', mayManage, async (c) => {
        const id = param(c, 'id');
        const answer = await withAccount(c, async ({ tx, session, payments }, account) => {
            const shift = await findShift(tx, session, id);
            if (shift === undefined)
                throw new AppError('NOT_FOUND');
            const { unpaid, total } = await findUnpaid({
                payments,
                billing: deps.callDock(c, 'billing', billingCalls, tx),
                tables: deps.callDock(c, 'tables', tablesCalls, tx),
                orders: deps.callDock(c, 'orders', ordersCalls, tx),
            });
            const held = account ? await holders(tx, session, account.countingSince) : [];
            return {
                ...{ unpaid, unpaidTotal: total, holders: held },
                quiet: await findQuiet(tx, session, shift, now()),
                people: await namesOf(tx, session, held.map((one) => one.staffId)),
            };
        });
        return c.json(answer);
    });
    /** How much cash whoever asks has on them, and what they handed over lately. */
    app.get('/mine', mayCollect, async (c) => {
        const staffId = staffOf(principalOf(c));
        if (staffId === null)
            return c.json({ heldPaise: 0, handovers: [], people: {} });
        const answer = await withAccount(c, async ({ tx, session }, account) => {
            const [mine] = account ? await holders(tx, session, account.countingSince, staffId) : [];
            const h = t.handovers;
            const rows = await tx
                .select()
                .from(h)
                .where(and(eq(h.tenantId, session.tenantId), eq(h.fromStaffId, staffId), isNull(h.undoneAt)))
                .orderBy(desc(h.at), desc(h.id))
                .limit(5);
            return {
                heldPaise: mine?.heldPaise ?? 0,
                handovers: rows.map((one) => ({
                    id: one.id,
                    at: one.at.toISOString(),
                    countedPaise: one.countedPaise,
                    expectedPaise: one.expectedPaise,
                    staffId: one.staffId,
                })),
                people: await namesOf(tx, session, rows.map((one) => one.staffId)),
            };
        });
        return c.json(answer);
    });
    /** Closed shifts, the newest first. Who may not see reports sees those they opened or closed. */
    app.get('/shifts', mayManage, async (c) => {
        const session = deps.getSession(c);
        const principal = principalOf(c);
        const { after, limit, show } = query(c, listInput);
        const s = t.shifts;
        const staffId = staffOf(principal);
        const mine = and(eq(s.tenantId, session.tenantId), isNotNull(s.closedAt), seesSums(principal) || staffId === null
            ? undefined
            : or(eq(s.openedBy, staffId), eq(s.closedBy, staffId)), show === 'unexplained'
            ? and(sql `${s.expectedPaise} <> ${s.countedPaise}`, isNull(s.reason))
            : undefined);
        const answer = await deps.dataDb.withTenant(session, async (tx) => {
            const rows = await tx
                .select()
                .from(s)
                .where(and(mine, after === undefined
                ? undefined
                : sql `(${s.openedAt}, ${s.id}) < (SELECT x.opened_at, x.id FROM ${s} x
                     WHERE x.tenant_id = ${session.tenantId} AND x.id = ${after})`))
                .orderBy(desc(s.openedAt), desc(s.id))
                .limit(limit + 1);
            const [all] = await tx.select({ total: count() }).from(s).where(mine);
            const people = await namesOf(tx, session, rows.flatMap((row) => [row.openedBy, row.closedBy]));
            return { rows, people, total: all?.total ?? 0 };
        });
        const { rows, next } = toPage(answer.rows, limit);
        return c.json({ shifts: rows.map(toRow), people: answer.people, total: answer.total, next });
    });
    app.get('/shifts/:id', mayManage, async (c) => {
        const id = param(c, 'id');
        const principal = principalOf(c);
        const shift = await withAccount(c, async ({ tx, session }) => {
            const found = await findShift(tx, session, id);
            const staffId = staffOf(principal);
            const isTheirs = seesSums(principal) ||
                found?.deviceId === deviceOf(principal) ||
                found?.openedBy === staffId ||
                found?.closedBy === staffId;
            if (found === undefined || !isTheirs)
                throw new AppError('NOT_FOUND');
            return viewOf(tx, session, found, seesSums(principal));
        });
        return c.json({ shift });
    });
    app.post('/events', mayReport, async (c) => {
        const session = deps.getSession(c);
        const principal = principalOf(c);
        const { name, from, to } = await readJson(c, eventInput);
        const id = changeIdOf(c);
        await deps.dataDb.withTenant(session, async (tx) => {
            const values = { name, fromAt: new Date(from), toAt: new Date(to) };
            const saved = await tx
                .insert(t.events)
                .values({ tenantId: session.tenantId, id, ...values, staffId: staffOf(principal) })
                .onConflictDoNothing()
                .returning({ id: t.events.id });
            if (saved.length > 0) {
                await recordActivity(tx, principal, { action: 'shifts.event_added', recordId: id });
            }
        });
        tellScreens(session, shiftsManifest, id);
        return c.json({ id });
    });
    app.post('/events/:id/remove', mayReport, async (c) => {
        const session = deps.getSession(c);
        const principal = principalOf(c);
        const id = param(c, 'id');
        const e = t.events;
        await deps.dataDb.withTenant(session, async (tx) => {
            const removed = await tx
                .update(e)
                .set({ removedAt: now() })
                .where(and(eq(e.tenantId, session.tenantId), eq(e.id, id), isNull(e.removedAt)))
                .returning({ id: e.id });
            if (removed.length > 0) {
                await recordActivity(tx, principal, { action: 'shifts.event_removed', recordId: id });
            }
        });
        tellScreens(session, shiftsManifest, id);
        return c.json({ id });
    });
    app.get('/events', mayReport, async (c) => {
        const session = deps.getSession(c);
        const { after, limit } = query(c, eventsInput);
        const e = t.events;
        const mine = and(eq(e.tenantId, session.tenantId), isNull(e.removedAt));
        const answer = await deps.dataDb.withTenant(session, async (tx) => {
            const rows = await tx
                .select()
                .from(e)
                .where(and(mine, after === undefined
                ? undefined
                : sql `(${e.fromAt}, ${e.id}) < (SELECT x.from_at, x.id FROM ${e} x
                     WHERE x.tenant_id = ${session.tenantId} AND x.id = ${after})`))
                .orderBy(desc(e.fromAt), desc(e.id))
                .limit(limit + 1);
            const [all] = await tx.select({ total: count() }).from(e).where(mine);
            return { rows, total: all?.total ?? 0 };
        });
        const { rows, next } = toPage(answer.rows, limit);
        return c.json({
            events: rows.map((row) => ({
                id: row.id,
                name: row.name,
                from: row.fromAt.toISOString(),
                to: row.toAt.toISOString(),
            })),
            total: answer.total,
            next,
        });
    });
    /** What was paid during an event, by way of paying. `null` when Payments is not there. */
    app.get('/events/:id', mayReport, async (c) => {
        const session = deps.getSession(c);
        const id = param(c, 'id');
        const e = t.events;
        const event = await deps.dataDb.withTenant(session, async (tx) => {
            const [found] = await tx
                .select()
                .from(e)
                .where(and(eq(e.tenantId, session.tenantId), eq(e.id, id)));
            if (found === undefined)
                throw new AppError('NOT_FOUND');
            const [from, to] = [found.fromAt.toISOString(), found.toAt.toISOString()];
            const everyone = { deviceIds: null, staffIds: null };
            const sums = await paymentsFor(c, tx).sumMoves({ from, to, ...everyone });
            const totals = new Map();
            for (const row of sums.ok ? sums.value.rows : []) {
                const so = totals.get(row.method) ?? { paise: 0, count: 0 };
                totals.set(row.method, {
                    paise: so.paise + row.takenPaise - row.reversedPaise - row.returnedPaise,
                    count: so.count + row.takenCount - row.reversedCount,
                });
            }
            return {
                ...{ id, name: found.name, from, to, isRemoved: found.removedAt !== null },
                totals: sums.ok ? [...totals].map(([method, all]) => ({ method, ...all })) : null,
            };
        });
        return c.json({ event });
    });
}
/** Tests give their own clock. */
export function createShiftsDock({ now = () => new Date(), } = {}) {
    return defineDock({
        manifest: shiftsManifest,
        registerRoutes: (app, deps) => registerRoutes(app, deps, now),
        offers: shiftsOffer,
        whenReadOnly: {
            // What belongs to a drawer that is open. Opening one begins something new.
            finishes: [
                'POST /shifts/:id/moves',
                'POST /moves/:id/undo',
                'POST /shifts/:id/handovers',
                'POST /handovers/:id/undo',
                'POST /shifts/:id/close',
                'POST /shifts/:id/reason',
            ],
        },
        async openItems({ session, dataDb }) {
            const s = t.shifts;
            const mine = and(eq(s.tenantId, session.tenantId), isNull(s.closedAt));
            return dataDb.withTenant(session, async (tx) => {
                const rows = await tx
                    .select({ id: s.id, name: s.deviceName })
                    .from(s)
                    .where(mine)
                    .orderBy(desc(s.openedAt), desc(s.id))
                    .limit(OPEN_LISTED);
                const [all] = await tx.select({ total: count() }).from(s).where(mine);
                return {
                    items: rows.map((r) => ({ kind: 'shift', id: r.id, label: `${r.name} has an open shift` })),
                    total: all?.total ?? 0,
                };
            });
        },
    });
}
export const shiftsDock = createShiftsDock();
