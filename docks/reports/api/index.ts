import {
  defineDock,
  getAllDockStates,
  type DockDefinition,
  type DockRouteDeps,
} from '@flicker/dock-sdk';
import {
  billingCalls,
  daySpan,
  menuCalls,
  ordersCalls,
  paymentsCalls,
  qrCalls,
  recordId,
  shiftsCalls,
} from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { getPrincipal, requirePermission } from '@flicker/station/staff';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { CHANGE_KINDS, type Changes, type Span } from '../figures';
import { reportsManifest } from '../manifest';
import {
  readChanges,
  readHours,
  readItems,
  readSummary,
  readTaxes,
  sumChanges,
  type Sources,
} from './collect';
import { makeWorkbook, type Everything } from './workbook';

type Ctx = Context<StationEnv>;

const PAGE = 50;
/** So many of one kind go into an Excel file. The file says so if there were more. */
const IN_FILE = 5_000;
const AT_ONCE = 500;

const changesQuery = z.object({ after: recordId.toLowerCase().optional() });
const changeKind = z.enum(CHANGE_KINDS);

/** Everything is read in one transaction, so the parts of a report are of one moment. */
function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  const mayReport = requirePermission('reports.view');

  function spanOf(c: Ctx): Span {
    const { fromDay, toDay } = c.req.query();
    const parsed = daySpan.safeParse({ fromDay, toDay });
    if (!parsed.success) throw new AppError('VALIDATION_FAILED');
    return parsed.data;
  }
  const withSources = <T>(c: Ctx, read: (from: Sources) => Promise<T>): Promise<T> => {
    const session = deps.getSession(c);
    const states = getAllDockStates(c);
    return deps.dataDb.withTenant(session, (tx) =>
      read({
        ...{ tx, session, now: now() },
        isOn: (dockId) => states[dockId] === 'on' || states[dockId] === 'read_only',
        billing: deps.callDock(c, 'billing', billingCalls, tx),
        orders: deps.callDock(c, 'orders', ordersCalls, tx),
        payments: deps.callDock(c, 'payments', paymentsCalls, tx),
        shifts: deps.callDock(c, 'shifts', shiftsCalls, tx),
        menu: deps.callDock(c, 'menu', menuCalls, tx),
        qr: deps.callDock(c, 'qr', qrCalls, tx),
      }),
    );
  };
  const page =
    <T extends object>(read: (from: Sources, span: Span) => Promise<T>) =>
    async (c: Ctx) => {
      const span = spanOf(c);
      return c.json(await withSources(c, (from) => read(from, span)));
    };

  app.get('/summary', mayReport, page(readSummary));
  app.get('/items', mayReport, page(readItems));
  app.get('/hours', mayReport, page(readHours));
  app.get('/taxes', mayReport, page(readTaxes));

  app.get('/changes/:kind', mayReport, async (c) => {
    const span = spanOf(c);
    const kind = changeKind.safeParse(c.req.param('kind'));
    const query = changesQuery.safeParse(c.req.query());
    if (!kind.success) throw new AppError('NOT_FOUND');
    if (!query.success) throw new AppError('VALIDATION_FAILED');
    const after = query.data.after ?? null;
    return c.json(
      await withSources(c, (from) =>
        readChanges(from, { span, kind: kind.data, after, limit: PAGE }),
      ),
    );
  });

  /** All of a kind, up to the limit of the file. */
  async function everyChange(from: Sources, span: Span): Promise<Everything['changes']> {
    const all: { kind: (typeof CHANGE_KINDS)[number]; list: Changes }[] = [];
    for (const { kind, count } of await sumChanges(from, span)) {
      if (count === 0) continue;
      let list = await readChanges(from, { span, kind, after: null, limit: AT_ONCE });
      while (list.next !== null && list.changes.length < IN_FILE) {
        const more = await readChanges(from, { span, kind, after: list.next, limit: AT_ONCE });
        list = {
          ...more,
          changes: [...list.changes, ...more.changes],
          people: { ...list.people, ...more.people },
        };
      }
      all.push({ kind, list: list.changes.length < list.total ? list : { ...list, next: null } });
    }
    return all;
  }

  /** A change, because the activity log says who took the figures along. */
  app.post('/excel', mayReport, async (c) => {
    const span = await readJson(c, daySpan);
    const principal = getPrincipal(c);
    const changeId = c.get('recordId');
    if (principal === undefined || changeId === undefined) throw new AppError('UNAUTHORIZED');
    const everything = await withSources(c, async (from): Promise<Everything> => {
      await recordActivity(from.tx, principal, {
        ...{ action: 'reports.downloaded', recordId: changeId, details: { ...span } },
      });
      return {
        summary: await readSummary(from, span),
        items: await readItems(from, span),
        hours: await readHours(from, span),
        tax: await readTaxes(from, span),
        changes: await everyChange(from, span),
      };
    });
    const { fromDay, toDay } = span;
    const name = fromDay === toDay ? fromDay : `${fromDay}-to-${toDay}`;
    return c.body(new Uint8Array(makeWorkbook(everything)), 200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="report-${name}.xlsx"`,
      'Cache-Control': 'no-store',
    });
  });
}

/** Tests give their own clock. */
export function createReportsDock({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}): DockDefinition {
  return defineDock({
    manifest: reportsManifest,
    // It only reads, so an owner who chose no outlet gets all of them together.
    acrossOutlets: true,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now),
    // It only reads, so nothing of it is ever open.
    openItems: () => Promise.resolve({ items: [], total: 0 }),
  });
}

export const reportsDock = createReportsDock();
