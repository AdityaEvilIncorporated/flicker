import { randomUUID } from 'node:crypto';
import {
  answerCalls,
  defineDock,
  toPage,
  type DockRouteDeps,
  type DockSetupStep,
} from '@flicker/dock-sdk';
import { printingCalls } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import {
  getPrincipal,
  requirePermission,
  type Principal,
  type StaffPrincipal,
} from '@flicker/station/staff';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import * as t from '../db/schema';
import { printingManifest } from '../manifest';
import { id as recordIdText } from '../offline-bodies';
import { losesText, readLogo, type Slip } from '../slips';
import {
  copyInput,
  listInput,
  logoInput,
  newPrinterInput,
  printerInput,
  renewInput,
  resultInput,
  settingsInput,
  takeInput,
} from './input';
import {
  addJob,
  askFor,
  clearOld,
  decide,
  finish,
  giveBack,
  keepCustomer,
  renew,
  takeJob,
  withdraw,
  type Asker,
  type Taken,
} from './jobs';
import {
  findOutlet,
  findPrinter,
  isJob,
  kindsFor,
  mayPrint,
  readSettings,
  Refused,
  refuse,
  saveSettings,
  tell,
  viewJob,
  type Job,
  type Printer,
  type Settings,
  type Work,
} from './store';

export { createPrintingSyncKinds, printingSyncKinds } from './offline';
export type { JobView, Settings } from './store';

const MAX_PRINTERS = 50;
/** Removed ones stay in the database, so they count here. */
const MAX_PRINTERS_EVER = 500;
const OPEN_LISTED = 50;
const OPEN = ['asking', 'waiting', 'taken', 'failed'] as const;

type Ctx = Context<StationEnv>;

function idParam(c: Ctx): string {
  const parsed = recordIdText.safeParse(c.req.param('id'));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data;
}
function principalOf(c: Ctx): Principal {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  return principal;
}
/** Printing happens at a device, so an owner who signed in by email elsewhere cannot do it. */
function atDevice(c: Ctx): StaffPrincipal {
  const principal = principalOf(c);
  if (principal.kind !== 'staff') throw new AppError('FORBIDDEN');
  return principal;
}
const askerOf = (person: Principal): Asker =>
  person.kind === 'staff'
    ? { staffId: person.staffId, deviceId: person.device.id }
    : { staffId: null, deviceId: null };

const viewPrinter = ({ id, outletId, name, paperMm, reach, purpose }: Printer) => ({
  id,
  outletId,
  name,
  paperMm,
  reach,
  purpose,
});

/** All that a device needs to print. `slipLines` and `slipBytes` in `slips.ts` turn `slip` into paper. */
function viewTaken({ job, printer, until }: Taken, { footer, logoId }: Settings) {
  if (job.content === null) throw new Error('A job without content was taken');
  const slip: Slip = {
    content: job.content,
    paper: printer.paperMm,
    copy: job.copy,
    practice: job.practice,
    footer,
  };
  return { job: viewJob(job), slip, logoId, until: until.toISOString() };
}

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  const mayManage = requirePermission('docks.manage');
  const maySetUpPrinters = requirePermission('devices.manage');

  const read = <T>(c: Ctx, work: (work: Work) => Promise<T>): Promise<T> => {
    const session = deps.getSession(c);
    return deps.dataDb.withTenant(session, (tx) => work({ tx, session, now: now() }));
  };
  /** One transaction, saved whole or not at all. A refusal is an answer. */
  async function save(c: Ctx, change: (work: Work) => Promise<object>): Promise<Response> {
    try {
      return c.json(await read(c, change));
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }
  /** The request's own id, which becomes the id of what it adds. */
  const newId = (c: Ctx): string => {
    const id = c.get('recordId');
    if (id === undefined) throw new AppError('RECORD_ID_REQUIRED');
    return id.toLowerCase();
  };
  /** Of a kind this person may see, and at the outlet of the device they are at. */
  async function mustSee({ tx, session }: Work, person: Principal, id: string): Promise<Job> {
    const [job] = await tx.select().from(t.jobs).where(isJob(session, id));
    if (job === undefined || !mayPrint(person, job.kind)) throw new AppError('NOT_FOUND');
    if (person.kind === 'staff' && job.outletId !== person.device.outletId) {
      throw new AppError('NOT_FOUND');
    }
    return job;
  }

  // Printers

  const listPrinters = async ({ tx, session: { tenantId } }: Work) => {
    const rows = await tx
      .select()
      .from(t.printers)
      .where(and(eq(t.printers.tenantId, tenantId), isNull(t.printers.archivedAt)))
      .orderBy(asc(t.printers.createdAt), asc(t.printers.id));
    return { printers: rows.map(viewPrinter) };
  };
  /** Whoever adds or renames takes turns, so that a name is never there twice. */
  const lockPrinters = ({ tx, session: { tenantId } }: Work) =>
    tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`printers:${tenantId}`}, 0))`);
  async function checkName(work: Work, outletId: string, name: string, except?: string) {
    const { printers } = await listPrinters(work);
    const taken = printers.some(
      (p) =>
        p.id !== except && p.outletId === outletId && p.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) refuse('name_taken');
    return printers.length;
  }

  app.get('/printers', async (c) => c.json(await read(c, listPrinters)));

  app.post('/printers', maySetUpPrinters, async (c) => {
    const { outletId: named, ...input } = await readJson(c, newPrinterInput);
    const [id, person] = [newId(c), principalOf(c)];
    return save(c, async (work) => {
      const { tx, session } = work;
      const { tenantId } = session;
      await lockPrinters(work);
      const [there] = await tx
        .select()
        .from(t.printers)
        .where(and(eq(t.printers.tenantId, tenantId), eq(t.printers.id, id)));
      if (there !== undefined) return listPrinters(work);
      const wanted = named ?? (person.kind === 'staff' ? person.device.outletId : null);
      const outlet = await findOutlet(tx, session, wanted);
      if (outlet === undefined) refuse('outlet_needed');
      const count = await checkName(work, outlet.id, input.name);
      const ever = await tx.$count(t.printers, eq(t.printers.tenantId, tenantId));
      if (count >= MAX_PRINTERS || ever >= MAX_PRINTERS_EVER) refuse('too_many_printers');
      await tx.insert(t.printers).values({ tenantId, id, outletId: outlet.id, ...input });
      await recordActivity(tx, person, {
        action: 'printing.printer_added',
        recordId: id,
        details: { reach: input.reach, purpose: input.purpose, paper: input.paperMm },
      });
      tell(session, id);
      return listPrinters(work);
    });
  });

  app.patch('/printers/:id', maySetUpPrinters, async (c) => {
    const [id, input, person] = [idParam(c), await readJson(c, printerInput), principalOf(c)];
    return save(c, async (work) => {
      const { tx, session } = work;
      await lockPrinters(work);
      const printer = await findPrinter(tx, session, id);
      if (printer === undefined) throw new AppError('NOT_FOUND');
      if (input.name !== undefined) await checkName(work, printer.outletId, input.name, id);
      await tx
        .update(t.printers)
        .set({ ...input, updatedAt: work.now } as Partial<typeof t.printers.$inferInsert>)
        .where(and(eq(t.printers.tenantId, session.tenantId), eq(t.printers.id, id)));
      await recordActivity(tx, person, {
        action: 'printing.printer_changed',
        recordId: id,
        details: { changed: Object.keys(input).map((key) => key.toLowerCase()) },
      });
      tell(session, id);
      return listPrinters(work);
    });
  });

  /** What waits for this printer alone can come out of any other from now on. */
  app.post('/printers/:id/archive', maySetUpPrinters, async (c) => {
    const [id, person] = [idParam(c), principalOf(c)];
    return save(c, async (work) => {
      const { tx, session, now: archivedAt } = work;
      const { tenantId } = session;
      const gone = await tx
        .update(t.printers)
        .set({ archivedAt, updatedAt: archivedAt })
        .where(
          and(
            eq(t.printers.tenantId, tenantId),
            eq(t.printers.id, id),
            isNull(t.printers.archivedAt),
          ),
        )
        .returning({ id: t.printers.id });
      if (gone.length > 0) {
        await tx
          .update(t.jobs)
          .set({ forPrinterId: null })
          .where(
            and(
              eq(t.jobs.tenantId, tenantId),
              eq(t.jobs.forPrinterId, id),
              inArray(t.jobs.state, [...OPEN, 'skipped']),
              ne(t.jobs.kind, 'test'),
            ),
          );
        // A test of a printer that is gone says nothing.
        await tx
          .update(t.jobs)
          .set({ state: 'skipped', finishedAt: archivedAt })
          .where(
            and(
              eq(t.jobs.tenantId, tenantId),
              eq(t.jobs.forPrinterId, id),
              inArray(t.jobs.state, ['waiting', 'failed']),
            ),
          );
        await recordActivity(tx, person, { action: 'printing.printer_removed', recordId: id });
        tell(session, id);
      }
      return listPrinters(work);
    });
  });

  /** Prints a few lines, on this printer only. */
  app.post('/printers/:id/test', async (c) => {
    const [printerId, id, person] = [idParam(c), newId(c), principalOf(c)];
    if (!mayPrint(person, 'test')) throw new AppError('FORBIDDEN');
    return save(c, async (work) => {
      const { tx, session, now: at } = work;
      const printer = await findPrinter(tx, session, printerId);
      if (printer === undefined) throw new AppError('NOT_FOUND');
      const outlet = await findOutlet(tx, session, printer.outletId);
      const { job } = await addJob(work, askerOf(person), {
        id,
        outletId: printer.outletId,
        thingId: id,
        partId: null,
        copy: false,
        practice: false,
        forPrinterId: printerId,
        customerId: null,
        content: { kind: 'test', outlet: outlet?.name ?? '', at: at.toISOString() },
      });
      return { job: viewJob(job) };
    });
  });

  // What the restaurant chose

  app.get('/settings', async (c) =>
    c.json({ settings: await read(c, ({ tx, session }) => readSettings(tx, session)) }),
  );
  app.put('/settings', mayManage, async (c) => {
    const [input, person] = [await readJson(c, settingsInput), principalOf(c)];
    return save(c, async (work) => {
      const { tx, session } = work;
      await saveSettings(work, input);
      await recordActivity(tx, person, {
        action: 'printing.settings_changed',
        details: { bills: input.bills, kitchen: input.kitchen, footer: input.footer !== null },
      });
      tell(session, session.tenantId);
      return { settings: await readSettings(tx, session) };
    });
  });

  app.get('/logo', async (c) => {
    const pbm = await read(c, async ({ tx, session }) => {
      const [row] = await tx
        .select({ pbm: t.settings.pbm })
        .from(t.settings)
        .where(eq(t.settings.tenantId, session.tenantId));
      return row?.pbm ?? null;
    });
    return c.json({ pbm: pbm?.toString('base64') ?? null });
  });
  app.put('/logo', mayManage, async (c) => {
    const [input, person] = [await readJson(c, logoInput), principalOf(c)];
    const pbm = input.pbm === null ? null : Buffer.from(input.pbm, 'base64');
    if (pbm !== null && readLogo(pbm) === undefined) throw new AppError('VALIDATION_FAILED');
    return save(c, async (work) => {
      const { tx, session } = work;
      await saveSettings(work, { pbm, logoId: pbm === null ? null : randomUUID() });
      await recordActivity(tx, person, {
        action: 'printing.logo_changed',
        details: { logo: pbm !== null },
      });
      tell(session, session.tenantId);
      return { settings: await readSettings(tx, session) };
    });
  });

  // Jobs

  app.get('/jobs', async (c) => {
    const parsed = listInput.safeParse(c.req.query());
    if (!parsed.success) throw new AppError('VALIDATION_FAILED');
    const { after, limit, show } = parsed.data;
    const person = principalOf(c);
    return c.json(
      await read(c, async ({ tx, session: { tenantId } }) => {
        const mine = and(
          eq(t.jobs.tenantId, tenantId),
          inArray(t.jobs.kind, kindsFor(person)),
          person.kind === 'staff' ? eq(t.jobs.outletId, person.device.outletId) : undefined,
          show === 'open' ? inArray(t.jobs.state, [...OPEN]) : undefined,
        );
        const found = await tx
          .select()
          .from(t.jobs)
          .where(
            and(
              mine,
              after === undefined
                ? undefined
                : sql`(${t.jobs.createdAt}, ${t.jobs.id}) < (SELECT p.created_at, p.id
                        FROM dk_printing_jobs p WHERE p.tenant_id = ${tenantId} AND p.id = ${after})`,
            ),
          )
          .orderBy(desc(t.jobs.createdAt), desc(t.jobs.id))
          .limit(limit + 1);
        const { rows, next } = toPage(found, limit);
        return { jobs: rows.map(viewJob), total: await tx.$count(t.jobs, mine), next };
      }),
    );
  });

  app.get('/jobs/:id', async (c) => {
    const [id, person] = [idParam(c), principalOf(c)];
    return c.json({ job: viewJob(await read(c, (work) => mustSee(work, person, id))) });
  });

  // `print` answers yes to being asked.
  for (const to of ['print', 'skip', 'retry'] as const) {
    app.post(`/jobs/:id/${to}`, async (c) => {
      const [id, person] = [idParam(c), principalOf(c)];
      return save(c, async (work) => {
        await mustSee(work, person, id);
        return { job: viewJob(await decide(work, id, to)) };
      });
    });
  }

  app.post('/jobs/:id/copy', async (c) => {
    const [jobId, id, person] = [idParam(c), newId(c), principalOf(c)];
    const { printerId } = await readJson(c, copyInput);
    return save(c, async (work) => {
      const { tx, session } = work;
      let from = await mustSee(work, person, jobId);
      if (from.customerId !== null && from.content !== null) {
        // The customer first and then the slip, as a deletion does. What was read before that could
        // come back in the copy.
        await keepCustomer(work, from.customerId);
        from = await mustSee(work, person, jobId);
      }
      const { content, kind, outletId, thingId, partId, practice, customerId } = from;
      if (kind === 'test') refuse('not_for_tests');
      if (content === null) refuse('no_longer_kept');
      if (printerId !== null) {
        const printer = await findPrinter(tx, session, printerId);
        if (printer === undefined) refuse('printer_gone');
        if (printer.outletId !== outletId) refuse('other_outlet');
      }
      const { job, repeat } = await addJob(work, askerOf(person), {
        id,
        outletId,
        thingId,
        partId,
        copy: true,
        practice,
        forPrinterId: printerId,
        customerId,
        content,
      });
      if (!repeat) await noteCopy(work, person, job);
      return { job: viewJob(job) };
    });
  });

  // A device at work

  app.post('/jobs/take', async (c) => {
    const [input, person] = [await readJson(c, takeInput), atDevice(c)];
    return save(c, async (work) => {
      const taker = {
        staffId: person.staffId,
        deviceId: person.device.id,
        outletId: person.device.outletId,
        kinds: kindsFor(person),
      };
      const taken = await takeJob(work, taker, input);
      if (taken === undefined) return { taken: null };
      return { taken: viewTaken(taken, await readSettings(work.tx, work.session)) };
    });
  });

  app.post('/jobs/:id/renew', async (c) => {
    const [id, { takeId }, person] = [idParam(c), await readJson(c, renewInput), atDevice(c)];
    return save(c, async (work) => ({
      until: (await renew(work, person.device.id, id, takeId)).toISOString(),
    }));
  });

  app.post('/jobs/:id/result', async (c) => {
    const [jobId, input, person] = [idParam(c), await readJson(c, resultInput), atDevice(c)];
    return save(c, async (work) => {
      const done = await finish(work, person.device.id, { ...input, jobId });
      if (done === undefined) throw new AppError('NOT_FOUND');
      return { job: viewJob(done.job), twice: done.twice };
    });
  });
}

/** Stays in the activity log when the job is long gone. */
const noteCopy = (
  { tx }: Work,
  person: Principal,
  { id, thingId, kind }: Pick<Job, 'id' | 'thingId' | 'kind'>,
) =>
  recordActivity(tx, person, {
    action: 'printing.copy_asked',
    recordId: thingId,
    details: { kind, job: id },
  });

const no = <R extends string>(reason: R) => ({ ok: false, refusal: { reason } }) as const;

export function createPrintingDock({ now = () => new Date() }: { now?: () => Date } = {}) {
  return defineDock({
    manifest: printingManifest,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now),
    /** How many slips wait, and nothing of what is on them. */
    registerDeviceRoutes: (app, deps) =>
      app.get('/waiting', async (c) => {
        const session = deps.getSession(c);
        const mine = and(
          eq(t.jobs.tenantId, session.tenantId),
          eq(t.jobs.outletId, deps.getOutletId(c)),
          eq(t.jobs.state, 'waiting'),
          ne(t.jobs.kind, 'test'),
        );
        const waiting = await deps.dataDb.withTenant(session, (tx) => tx.$count(t.jobs, mine));
        return c.json({ waiting });
      }),
    whenReadOnly: {
      // Slips that were asked for before still come out.
      finishes: [
        'POST /jobs/:id/print',
        'POST /jobs/:id/skip',
        'POST /jobs/:id/retry',
        'POST /jobs/take',
        'POST /jobs/:id/renew',
        'POST /jobs/:id/result',
      ],
    },
    offers: answerCalls(printingCalls)({
      print: {
        // Each kind has its own right, checked below.
        staff: 'any_role',
        async answer({ tx, session, caller }, input) {
          const work = { tx, session, now: now() };
          const person = caller.kind === 'staff' ? caller.principal : undefined;
          const { kind } = input.content;
          if (caller.kind === 'staff') {
            const { principal, acceptedBy } = caller;
            const may = [principal, ...(acceptedBy !== undefined ? [acceptedBy] : [])];
            if (!may.some((p) => mayPrint(p, kind))) return no('not_allowed');
          }
          // Nobody would be there to say who asked.
          if (input.copy && person === undefined) return no('not_allowed');
          // What a diner sent goes to the kitchen by the restaurant's own choice, and nothing else.
          if (caller.kind === 'diner' && (kind !== 'kitchen' || input.asked)) {
            return no('not_allowed');
          }
          const outletId =
            input.outletId ?? (person?.kind === 'staff' ? person.device.outletId : null);
          try {
            const asker =
              person === undefined ? { staffId: null, deviceId: null } : askerOf(person);
            const job = await askFor(work, asker, { ...input, id: randomUUID(), outletId });
            const { footer } = await readSettings(tx, session);
            const loses = losesText({ content: input.content, footer });
            if (job === 'not_wanted') {
              return { ok: true, value: { state: job, jobId: null, losesText: loses } };
            }
            if (input.copy && person !== undefined) await noteCopy(work, person, job);
            return { ok: true, value: { state: job.state, jobId: job.id, losesText: loses } };
          } catch (err) {
            if (!(err instanceof Refused)) throw err;
            const { reason } = err.refusal;
            if (reason === 'outlet_needed' || reason === 'customer_gone' || reason === 'id_used') {
              return no(reason);
            }
            throw err;
          }
        },
      },
      withdraw: {
        // Whoever may change the bill or the ticket, which the asking dock has checked.
        staff: 'any_role',
        async answer({ tx, session }, { kind, thingId, partId }) {
          const work = { tx, session, now: now() };
          return { ok: true, value: await withdraw(work, { kind, thingId, partId }) };
        },
      },
      readKitchenPrinting: {
        staff: 'any_role',
        async answer({ tx, session, caller }) {
          const { kitchen } = await readSettings(tx, session);
          const { tenantId } = session;
          // Someone at a device means its own outlet. An owner elsewhere means all of them.
          const person = caller.kind === 'staff' ? caller.principal : undefined;
          const outletId = person?.kind === 'staff' ? person.device.outletId : undefined;
          const forKitchen = and(
            eq(t.printers.tenantId, tenantId),
            isNull(t.printers.archivedAt),
            inArray(t.printers.purpose, ['kitchen', 'both']),
            outletId === undefined ? undefined : eq(t.printers.outletId, outletId),
          );
          const prints = kitchen !== 'never' && (await tx.$count(t.printers, forKitchen)) > 0;
          return { ok: true, value: { prints } };
        },
      },
    }),
    async onTick(context) {
      await giveBack(context);
      await clearOld(context);
    },
    /** Slips that have not come out yet. */
    openItems: ({ dataDb, session }) =>
      dataDb.withTenant(session, async (tx) => {
        const open = and(eq(t.jobs.tenantId, session.tenantId), inArray(t.jobs.state, [...OPEN]));
        const rows = await tx
          .select()
          .from(t.jobs)
          .where(open)
          .orderBy(desc(t.jobs.createdAt), desc(t.jobs.id))
          .limit(OPEN_LISTED);
        const words = { bill: 'Bill', kitchen: 'Kitchen slip', test: 'Test print' };
        return {
          items: rows.map((job) => ({
            kind: 'print',
            id: job.id,
            label: [words[job.kind], job.kind === 'test' ? null : viewJob(job).label]
              .filter(Boolean)
              .join(' '),
          })),
          total: await tx.$count(t.jobs, open),
        };
      }),
    setup: {
      routes: [
        'GET /printers',
        'POST /printers',
        'PATCH /printers/:id',
        'POST /printers/:id/archive',
        'GET /settings',
        'PUT /settings',
        'GET /logo',
        'PUT /logo',
      ],
      async steps({ tx, session }): Promise<DockSetupStep[]> {
        const count = await tx.$count(
          t.printers,
          and(eq(t.printers.tenantId, session.tenantId), isNull(t.printers.archivedAt)),
        );
        return [
          {
            screen: 'printers',
            title: 'Add a printer',
            detail:
              count === 0
                ? 'For bills and kitchen slips'
                : `${count} printer${count === 1 ? '' : 's'}`,
            done: count > 0,
          },
        ];
      },
    },
  });
}

export const printingDock = createPrintingDock();
