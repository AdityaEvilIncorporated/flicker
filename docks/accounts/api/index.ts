import { defineDock, pageInput, type DockDefinition, type DockRouteDeps } from '@flicker/dock-sdk';
import { billingCalls, paymentsCalls, recordId, shiftsCalls, stockCalls } from '@flicker/schemas';
import { AppError, cleanJpeg, MAX_PHOTO_BYTES, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { defineEventConsumer, type EventConsumer } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import {
  can,
  getPrincipal,
  requirePermission,
  useApproval,
  type Principal,
} from '@flicker/station/staff';
import type { Tx } from '@flicker/db';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import type { FilesPage } from '../figures';
import { accountsManifest } from '../manifest';
import {
  addOwed,
  addPaid,
  chargeBill,
  followBill,
  listAccounts,
  listRoom,
  readAccount,
  readBill,
  setLimit,
  takeBackEntry,
  takeBillOff,
} from './customers';
import {
  addExpense,
  addPhoto,
  countedExpenses,
  listExpenses,
  readPhoto,
  spentElsewhere,
  takeBackExpense,
} from './expenses';
import { makeGstr1, sumGst } from './gstr1';
import {
  chargeInput,
  expenseInput,
  limitInput,
  monthInput,
  offInput,
  owedInput,
  paidInput,
  reasonInput,
  tallyInput,
} from './input';
import { readMonth } from './month';
import { Refused, refuse, spanOf, type Act, type Sources } from './store';
import { ledgersXml, makeVouchers, vouchersXml } from './tally';

type Ctx = Context<StationEnv>;

function param(c: Ctx, name: string): string {
  const parsed = recordId.safeParse(c.req.param(name));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data.toLowerCase();
}
function query<S extends z.ZodType>(c: Ctx, schema: S, names: readonly string[]): z.output<S> {
  const given = c.req.query();
  const asked = Object.fromEntries(names.flatMap((n) => (n in given ? [[n, given[n]]] : [])));
  const parsed = schema.safeParse(asked);
  if (!parsed.success) throw new AppError('VALIDATION_FAILED');
  return parsed.data;
}
const monthOf = (c: Ctx) => query(c, monthInput, ['month']).month;
const pageOf = (c: Ctx) => query(c, pageInput, ['after', 'limit']);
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

const approveBy =
  (principal: Principal, tx: Tx, at: Date): Act['approve'] =>
  async ({ approvalId, ...about }) => {
    if (can(principal.role, about.action)) return null;
    const needed = { action: about.action, amountPaise: about.amountPaise };
    if (approvalId === null || principal.kind !== 'staff') refuse('needs_approval', needed);
    try {
      return (await useApproval(tx, principal, { approvalId, ...about }, at)).approvedBy;
    } catch (err) {
      if (err instanceof AppError && err.code === 'APPROVAL_REQUIRED') {
        refuse('needs_approval', needed);
      }
      throw err;
    }
  };

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  const mayManage = requirePermission('accounts.manage');
  /** One GST registration covers all outlets, so a manager of one has no such file. */
  const mayFile = requirePermission('docks.manage');
  /** Whoever takes the money for a bill may also put it on an account, up to the limit. */
  const mayCharge = requirePermission('payments.record');

  const sourcesOf = (c: Ctx, tx: Tx): Sources => ({
    ...{ tx, session: deps.getSession(c) },
    billing: deps.callDock(c, 'billing', billingCalls, tx),
    payments: deps.callDock(c, 'payments', paymentsCalls, tx),
    shifts: deps.callDock(c, 'shifts', shiftsCalls, tx),
    stock: deps.callDock(c, 'stock', stockCalls, tx),
  });
  const withSources = <T>(c: Ctx, work: (from: Sources) => Promise<T>): Promise<T> =>
    deps.dataDb.withTenant(deps.getSession(c), (tx) => work(sourcesOf(c, tx)));
  /** For the accountant: always the whole restaurant, whichever outlet was chosen. */
  const ofAllOutlets = <T>(c: Ctx, work: (from: Sources) => Promise<T>): Promise<T> => {
    const session = { tenantId: deps.getSession(c).tenantId };
    return deps.dataDb.withTenant(session, (tx) => work({ ...sourcesOf(c, tx), session }));
  };
  async function orRefusal(c: Ctx, work: () => Promise<Response>): Promise<Response> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }
  const read = (c: Ctx, work: (from: Sources) => Promise<object>) =>
    orRefusal(c, async () => c.json(await withSources(c, work)));
  /** One change in one transaction. What was refused is answered with the reason. */
  const change = (c: Ctx, work: (act: Act) => Promise<object>) =>
    orRefusal(c, async () => {
      const principal = principalOf(c);
      const [changeId, at] = [changeIdOf(c), now()];
      const answer = await withSources(c, (from) =>
        work({
          ...{ ...from, changeId, at, approve: approveBy(principal, from.tx, at) },
          staffId: principal.kind === 'staff' ? principal.staffId : null,
          log: (activity, approvedBy) =>
            recordActivity(from.tx, principal, {
              ...activity,
              ...(approvedBy ? { approvedBy } : {}),
            }),
        }),
      );
      tellScreens(deps.getSession(c), accountsManifest, changeId);
      return c.json(answer);
    });

  app.get('/month', mayManage, (c) => {
    const month = monthOf(c);
    return read(c, (from) => readMonth(from, month));
  });

  // Expenses

  app.get('/expenses', mayManage, (c) => {
    const [month, page] = [monthOf(c), pageOf(c)];
    return read(c, async (from) => ({
      ...(await listExpenses(from, spanOf(month), page)),
      ...(await spentElsewhere(from, spanOf(month))),
    }));
  });
  app.post('/expenses', mayManage, async (c) => {
    const input = await readJson(c, expenseInput);
    return change(c, (act) => addExpense(act, input));
  });
  app.post('/expenses/:id/take-back', mayManage, async (c) => {
    const id = param(c, 'id');
    const { reason } = await readJson(c, reasonInput);
    return change(c, (act) => takeBackExpense(act, id, reason));
  });
  app.post('/photos', mayManage, async (c) => {
    if (c.req.header('content-type')?.trim().toLowerCase() !== 'image/jpeg') {
      throw new AppError('UNSUPPORTED_MEDIA_TYPE');
    }
    const sent = c.get('rawBody') ?? new Uint8Array(0);
    if (sent.byteLength > MAX_PHOTO_BYTES) throw new AppError('PAYLOAD_TOO_LARGE');
    const jpeg = cleanJpeg(sent);
    if (jpeg === undefined) throw new AppError('VALIDATION_FAILED');
    return change(c, (act) => addPhoto(act, jpeg));
  });
  app.get('/photos/:id', mayManage, async (c) => {
    const id = param(c, 'id');
    const jpeg = await withSources(c, (from) => readPhoto(from, id));
    return c.body(new Uint8Array(jpeg), 200, {
      'Content-Type': 'image/jpeg',
      // Never kept by the browser: the next person at this device may not see it.
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    });
  });

  // Customers who pay later

  app.get('/customers', mayManage, (c) =>
    read(c, async (from) => ({ accounts: await listAccounts(from) })),
  );
  app.get('/customers/:id', mayManage, (c) => {
    const [id, page] = [param(c, 'id'), pageOf(c)];
    return read(c, (from) => readAccount(from, id, page));
  });
  app.post('/customers/:id', mayManage, async (c) => {
    const id = param(c, 'id');
    const { limitPaise } = await readJson(c, limitInput);
    return change(c, async (act) => ({ account: await setLimit(act, id, limitPaise) }));
  });
  app.post('/customers/:id/owed', mayManage, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, owedInput);
    return change(c, async (act) => ({ account: await addOwed(act, id, input) }));
  });
  app.post('/customers/:id/paid', mayManage, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, paidInput);
    return change(c, async (act) => ({ account: await addPaid(act, id, input) }));
  });
  app.post('/entries/:id/take-back', mayManage, async (c) => {
    const id = param(c, 'id');
    const { reason } = await readJson(c, reasonInput);
    return change(c, async (act) => ({ account: await takeBackEntry(act, id, reason) }));
  });

  // On a bill

  app.get('/room', mayCharge, (c) =>
    read(c, async (from) => ({ customers: await listRoom(from) })),
  );
  app.get('/bills/:id', mayCharge, (c) => {
    const id = param(c, 'id');
    return read(c, async (from) => ({ bill: await readBill(from, id) }));
  });
  app.post('/bills/:id/charge', mayCharge, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, chargeInput);
    return change(c, async (act) => ({ bill: await chargeBill(act, id, input) }));
  });
  app.post('/bills/:id/take-off', mayManage, async (c) => {
    const id = param(c, 'id');
    const { customerId } = await readJson(c, offInput);
    return change(c, async (act) => ({ bill: await takeBillOff(act, id, customerId) }));
  });

  // For the accountant

  const papersOf = async (from: Sources, month: string) => {
    const papers = await from.billing.readTaxPapers({ month });
    return papers.ok ? papers.value : undefined;
  };
  /** Asked before the transaction: it reads another database. */
  const gstinOf = async (c: Ctx) => (await deps.readBusiness(c))?.gstin ?? null;

  app.get('/files', mayFile, async (c) => {
    const month = monthOf(c);
    const gstin = await gstinOf(c);
    const page = await ofAllOutlets(c, async (from): Promise<FilesPage> => {
      const papers = await papersOf(from, month);
      if (papers === undefined) return { month, gst: 'no_billing', sums: null };
      const sums = sumGst(papers);
      const count = sums.businessBills + sums.otherBills + sums.creditNotes;
      const isRegular =
        papers.bills.length + papers.notes.length > 0 ||
        papers.rows.some((row) => row.regime === 'regular');
      const gst =
        gstin === null || (count > 0 && !isRegular)
          ? 'not_registered'
          : count === 0
            ? 'no_bills'
            : 'ready';
      return { month, gst, sums: gst === 'ready' ? sums : null };
    });
    return c.json(page);
  });
  const fileHeaders = (type: string, name: string) => ({
    ...{ 'Content-Type': type, 'Cache-Control': 'no-store' },
    'Content-Disposition': `attachment; filename="${name}"`,
    'X-Content-Type-Options': 'nosniff',
  });
  /** A change, because the activity log says who took the figures along. */
  const logged = (c: Ctx, from: Sources, details: Record<string, string>) =>
    recordActivity(from.tx, principalOf(c), {
      ...{ action: 'accounts.downloaded', recordId: changeIdOf(c), details },
    });

  app.post('/files/gst', mayFile, async (c) => {
    const { month } = await readJson(c, monthInput);
    const gstin = await gstinOf(c);
    return orRefusal(c, async () => {
      const file = await ofAllOutlets(c, async (from) => {
        const papers = (await papersOf(from, month)) ?? refuse('no_billing');
        if (gstin === null) refuse('not_registered');
        await logged(c, from, { file: 'gst', ...spanOf(month) });
        return makeGstr1(papers, gstin, month);
      });
      const name = `GSTR1-${month}.json`;
      return c.body(JSON.stringify(file), 200, fileHeaders('application/json', name));
    });
  });
  app.post('/files/tally', mayFile, async (c) => {
    const { month, part } = await readJson(c, tallyInput);
    const span = spanOf(month);
    const file = await ofAllOutlets(c, async (from) => {
      const none = { bills: [], notes: [], days: [], rows: [], refunds: [], numbers: [] };
      const papers = (await papersOf(from, month)) ?? none;
      const { petty } = await spentElsewhere(from, span);
      await logged(c, from, { file: `tally_${part}`, ...span });
      return makeVouchers(papers, await countedExpenses(from, span), petty ?? []);
    });
    const xml = part === 'ledgers' ? ledgersXml(file) : vouchersXml(file);
    return c.body(xml, 200, fileHeaders('application/xml', `Tally-${month}-${part}.xml`));
  });
}

/** Tests give their own clock. */
export function createAccountsConsumer(now: () => Date = () => new Date()): EventConsumer {
  return defineEventConsumer(accountsManifest, {
    'billing.bill.changed': async ({ tx, session, event, callDock }) => {
      const at = now();
      await followBill(
        {
          ...{ tx, session, at, changeId: event.id, staffId: null },
          billing: callDock('billing', billingCalls),
          payments: callDock('payments', paymentsCalls),
          shifts: callDock('shifts', shiftsCalls),
          stock: callDock('stock', stockCalls),
          approve: () => refuse('needs_approval'),
          log: () => Promise.resolve(),
        },
        event.recordId,
      );
      tellScreens(session, accountsManifest, event.recordId);
    },
    // Nothing is kept of it: a bill that is open on a screen has nothing left for an account.
    'payments.bill.paid': ({ session, event }) => {
      tellScreens(session, accountsManifest, event.recordId);
      return Promise.resolve();
    },
  });
}
export const accountsConsumer = createAccountsConsumer();

export function createAccountsDock({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}): DockDefinition {
  return defineDock({
    manifest: accountsManifest,
    acrossOutlets: true,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now),
    // A mistake can be put right, and somebody who owes something can pay it. Nothing new comes in.
    whenReadOnly: {
      finishes: [
        'POST /expenses/:id/take-back',
        'POST /customers/:id/paid',
        'POST /entries/:id/take-back',
        'POST /bills/:id/take-off',
        'POST /files/gst',
        'POST /files/tally',
      ],
    },
    // Money that is owed stays readable, so turning it off loses nothing.
    openItems: () => Promise.resolve({ items: [], total: 0 }),
  });
}
export const accountsDock = createAccountsDock();
