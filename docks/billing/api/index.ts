import {
  defineDock,
  toPage,
  type DockDefinition,
  type DockRouteDeps,
  type DockSetupStep,
} from '@flicker/dock-sdk';
import {
  ordersCalls,
  printingCalls,
  recordId,
  rewardsCalls,
  type PrintingCalls,
} from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { tellScreens } from '@flicker/station/live';
import {
  can,
  getPrincipal,
  requirePermission,
  useApproval,
  type Principal,
} from '@flicker/station/staff';
import { and, desc, eq, exists, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import * as t from '../db/schema';
import { billingManifest } from '../manifest';
import { billingOffer } from './calls';
import { refundBill, splitBill, takeChargeOff } from './changes';
import {
  billedInput,
  listInput,
  newBill,
  numbersInput,
  previewInput,
  refundInput,
  rulesInput,
  splitInput,
  usedInput,
  voidInput,
} from './input';
import { billedOf, issueBill, preview, voidBill, type Approve, type DeviceAct } from './issue';
import { printAgain, printChanged, printNew, type Asked } from './print';
import {
  copyBusiness,
  findRules,
  newestBusiness,
  newestRules,
  numbersFor,
  sameRules,
  saveRules,
  taxTypeFits,
} from './setup';
import {
  findBill,
  lock,
  lockBill,
  payablePaise,
  Refused,
  refuse,
  toView,
  withContents,
  type Act,
  type Bill,
} from './store';
import { usedNumbers } from './used';

type Ctx = Context<StationEnv>;

function param(c: Ctx, name: string): string {
  const parsed = recordId.safeParse(c.req.param(name));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data.toLowerCase();
}

function principalOf(c: Ctx): Principal {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  return principal;
}

const approveBy =
  (principal: Principal, act: Act): Approve =>
  async ({ approvalId, ...about }) => {
    if (can(principal.role, about.action)) return undefined;
    const needed = { action: about.action, amountPaise: about.amountPaise };
    if (approvalId === null || principal.kind !== 'staff') refuse('needs_approval', needed);
    try {
      const { approvedBy } = await useApproval(act.tx, principal, { approvalId, ...about }, act.at);
      return approvedBy;
    } catch (err) {
      if (err instanceof AppError && err.code === 'APPROVAL_REQUIRED') {
        refuse('needs_approval', needed);
      }
      throw err;
    }
  };

/** Bills and their numbers belong to a shared device. An owner by email reads, voids and refunds. */
function onDevice(act: Act): DeviceAct {
  const { staffId, deviceId } = act;
  if (staffId === null || deviceId === null) throw new AppError('DEVICE_REQUIRED');
  return { ...act, staffId, deviceId };
}

/** What is done about paper, once the bill is saved. It never stops the bill. */
type Saved = (printing: PrintingCalls, bill: Bill, act: Act) => Promise<unknown>;

const noPaper: Saved = async () => undefined;

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  const mayIssue = requirePermission('bills.issue');
  const mayCollect = requirePermission('payments.collect');
  const maySeeReports = requirePermission('reports.view');
  const mayManage = requirePermission('docks.manage');

  async function answer(c: Ctx, work: () => Promise<object>): Promise<Response> {
    try {
      return c.json(await work());
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }

  /** One transaction: saved whole or not at all. */
  function run<T>(c: Ctx, work: (act: Act, principal: Principal) => Promise<T>): Promise<T> {
    const session = deps.getSession(c);
    const principal = principalOf(c);
    const changeId = c.get('recordId');
    if (changeId === undefined) throw new AppError('RECORD_ID_REQUIRED');
    const at = now();
    return deps.dataDb.withTenant(session, (tx) =>
      work(
        {
          tx,
          session,
          changeId: changeId.toLowerCase(),
          at,
          now: at,
          staffId: principal.kind === 'staff' ? principal.staffId : null,
          deviceId: principal.kind === 'staff' ? principal.device.id : null,
          offline: false,
          log: (activity, approvedBy) =>
            recordActivity(tx, principal, {
              ...activity,
              ...(approvedBy !== undefined ? { approvedBy } : {}),
            }),
        },
        principal,
      ),
    );
  }

  /** A change to one bill. Other screens are told once it is saved. */
  async function change(
    c: Ctx,
    billId: string,
    work: (act: Act, principal: Principal) => Promise<{ repeat: boolean }>,
    show: (bill: Bill) => object = (bill) => ({ bill: toView(bill) }),
    onSaved: Saved = printChanged,
  ): Promise<Response> {
    return answer(c, async () => {
      const { bill, repeat } = await run(c, async (act, principal) => {
        const { repeat } = await work(act, principal);
        const bill = await findBill(act.tx, act.session, billId);
        if (bill === undefined) throw new Error('The bill is not there');
        // Not again for a repeat: what came of it may be on paper already.
        if (!repeat) {
          await onSaved(deps.callDock(c, 'printing', printingCalls, act.tx), bill, act);
        }
        return { bill, repeat };
      });
      if (repeat) c.header('X-Idempotent-Replay', 'true');
      else tellScreens(deps.getSession(c), billingManifest, billId);
      return show(bill);
    });
  }

  // How the restaurant taxes its bills

  app.get('/tax', mayCollect, async (c) => {
    const session = deps.getSession(c);
    const business = await deps.readBusiness(c);
    const rules = await deps.dataDb.withTenant(session, (tx) => newestRules(tx, session));
    return c.json({ rules: rules ?? null, business });
  });

  /** Counts for new bills only. Old bills keep the rules they were made with. */
  app.post('/tax', mayManage, async (c) => {
    const input = await readJson(c, rulesInput);
    return answer(c, async () => {
      const rules = await run(c, async (act) => {
        const rules = { id: act.changeId, ...input };
        await lock(act, 'setup');
        const earlier = await findRules(act.tx, act.session, rules.id);
        if (earlier !== undefined) {
          if (!sameRules(earlier, rules)) refuse('id_used');
          return earlier;
        }
        await saveRules(act, rules);
        await act.log({
          action: 'bills.tax_changed',
          recordId: rules.id,
          details: {
            regime: rules.regime,
            typedTaxClass: rules.typedTaxClass,
            roundToRupee: rules.roundToRupee,
            discountLimit: rules.discountLimitPercent,
            serviceCharge: rules.serviceCharge?.percent ?? 0,
            serviceCode: Number(rules.serviceCode),
          },
        });
        return rules;
      });
      tellScreens(deps.getSession(c), billingManifest, rules.id);
      return { rules };
    });
  });

  // Numbers

  /**
   * What this device numbers its bills with, and all it needs to make them without internet. It asks
   * when it starts, and says what it remembers. Then it counts on by itself.
   */
  app.post('/numbers/mine', mayIssue, async (c) => {
    const { known } = await readJson(c, numbersInput);
    const details = await deps.readBusiness(c);
    return answer(c, () =>
      run(c, async (act) => {
        const numbers = await numbersFor(onDevice(act), known);
        const rules = await newestRules(act.tx, act.session);
        const business = details === null ? null : await copyBusiness(act, details);
        return { ...numbers, rules: rules ?? null, business };
      }),
    );
  });

  /** For the tax return: the numbers of bills and credit notes in a month, and those left out. */
  app.get('/numbers/used', maySeeReports, async (c) => {
    const session = deps.getSession(c);
    const { month } = usedInput.parse(c.req.query());
    return c.json(await deps.dataDb.withTenant(session, (tx) => usedNumbers(tx, session, month)));
  });

  // Bills

  app.post('/preview', mayIssue, async (c) => {
    const input = await readJson(c, previewInput);
    return answer(c, () =>
      run(c, (act) =>
        preview(act, deps.callDock(c, 'orders', ordersCalls, act.tx), input, deps.readOnlySince(c)),
      ),
    );
  });

  /** `slip` says what came of the paper. Null when nobody prints here. */
  app.post('/bills', mayIssue, async (c) => {
    const input = await readJson(c, newBill);
    // From the other database, so before the transaction.
    const details = await deps.readBusiness(c);
    let slip: Asked | null = null;
    return change(
      c,
      input.id,
      (act, principal) =>
        issueBill(
          onDevice(act),
          {
            orders: deps.callDock(c, 'orders', ordersCalls, act.tx),
            rewards: deps.callDock(c, 'rewards', rewardsCalls, act.tx),
          },
          input,
          details,
          approveBy(principal, act),
          deps.readOnlySince(c),
        ),
      (bill) => ({ bill: toView(bill), slip }),
      async (printing, bill, act) => {
        if (input.corrects !== null) {
          const old = await findBill(act.tx, act.session, input.corrects.billId);
          if (old !== undefined) await printChanged(printing, old);
        }
        slip = await printNew(printing, bill);
      },
    );
  });

  /** Prints the bill, or a copy once it has been printed. */
  app.post('/bills/:id/print', mayCollect, async (c) => {
    const billId = param(c, 'id');
    return answer(c, () =>
      run(c, async (act) => {
        const bill = await lockBill(act, billId);
        const printing = deps.callDock(c, 'printing', printingCalls, act.tx);
        return { slip: await printAgain(printing, bill, act.at) };
      }),
    );
  });

  /** Which lines of these orders are on a bill already. Screens ask before they offer to bill them. */
  app.get('/billed', mayCollect, async (c) => {
    const session = deps.getSession(c);
    const { orders } = billedInput.parse(c.req.query());
    const lines = await deps.dataDb.withTenant(session, (tx) => billedOf({ tx, session }, orders));
    return c.json({ lines });
  });

  /** Newest first. */
  app.get('/bills', mayCollect, async (c) => {
    const session = deps.getSession(c);
    const { tenantId } = session;
    const { after, limit, day, orderId } = listInput.parse(c.req.query());
    // Who only takes payments sees the bills of an order, not what the restaurant took all day.
    if (orderId === undefined && !can(principalOf(c).role, 'bills.issue')) {
      throw new AppError('FORBIDDEN');
    }
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      let older;
      if (after !== undefined) {
        const [last] = await tx
          .select({ at: sql<string>`${t.bills.issuedAt}::text` })
          .from(t.bills)
          .where(and(eq(t.bills.tenantId, tenantId), eq(t.bills.id, after)));
        if (last === undefined) throw new AppError('NOT_FOUND');
        older = sql`(${t.bills.issuedAt}, ${t.bills.id}) < (${last.at}::timestamptz, ${after}::uuid)`;
      }
      const forOrder =
        orderId === undefined
          ? undefined
          : exists(
              tx
                .select({ id: t.lines.id })
                .from(t.lines)
                .where(
                  and(
                    eq(t.lines.tenantId, tenantId),
                    eq(t.lines.orderId, orderId),
                    eq(t.lines.billId, t.bills.id),
                  ),
                ),
            );
      const found = await tx
        .select()
        .from(t.bills)
        .where(
          and(
            eq(t.bills.tenantId, tenantId),
            day === undefined ? undefined : eq(t.bills.day, day),
            forOrder,
            older,
          ),
        )
        .orderBy(desc(t.bills.issuedAt), desc(t.bills.id))
        .limit(limit + 1);
      const { rows, next } = toPage(found, limit);
      return { bills: (await withContents(tx, session, rows)).map(toView), next };
    });
    return c.json(page);
  });

  app.get('/bills/:id', mayCollect, async (c) => {
    const session = deps.getSession(c);
    const id = param(c, 'id');
    const bill = await deps.dataDb.withTenant(session, (tx) => findBill(tx, session, id));
    if (bill === undefined) throw new AppError('NOT_FOUND');
    return c.json({ bill: toView(bill) });
  });

  app.post('/bills/:id/void', mayIssue, async (c) => {
    const billId = param(c, 'id');
    const input = await readJson(c, voidInput);
    return change(c, billId, (act, principal) =>
      voidBill(
        act,
        { ...input, billId, kind: 'void', otherBillId: null },
        approveBy(principal, act),
      ),
    );
  });

  app.post('/bills/:id/refunds', mayIssue, async (c) => {
    const billId = param(c, 'id');
    const input = await readJson(c, refundInput);
    return change(
      c,
      billId,
      (act, principal) => refundBill(act, { ...input, billId }, approveBy(principal, act)),
      undefined,
      noPaper,
    );
  });

  /** One tap for anyone on the staff. The answer has nothing else from the bill: not all see bills. */
  app.post('/bills/:id/service-charge/off', async (c) => {
    principalOf(c);
    const billId = param(c, 'id');
    return change(
      c,
      billId,
      (act) => takeChargeOff(act, billId),
      (bill) => ({ billId, payablePaise: payablePaise(bill) }),
    );
  });

  app.post('/bills/:id/split', mayCollect, async (c) => {
    const billId = param(c, 'id');
    const input = await readJson(c, splitInput);
    return change(c, billId, (act) => splitBill(act, { ...input, billId }), undefined, noPaper);
  });
}

/** `now` is for tests: a bill's day, year and number depend on it. */
export function createBillingDock({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}): DockDefinition {
  return defineDock({
    manifest: billingManifest,
    offers: billingOffer,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now),
    whenReadOnly: {
      finishes: [
        'POST /numbers/mine',
        // Only for orders from before. The two ask `readOnlySince`.
        'POST /preview',
        'POST /bills',
        'POST /bills/:id/void',
        'POST /bills/:id/refunds',
        'POST /bills/:id/service-charge/off',
        'POST /bills/:id/split',
        'POST /bills/:id/print',
      ],
    },
    setup: {
      // Without it the first bill is refused, in front of the guest.
      async steps(where): Promise<DockSetupStep[]> {
        const rules = await newestRules(where.tx, where.session);
        const business = await newestBusiness(where);
        const fits =
          rules !== undefined &&
          (business === undefined || taxTypeFits(rules.regime, business.gstin));
        return [
          {
            screen: 'tax',
            title: 'Bills and tax',
            detail: fits
              ? 'Saved'
              : rules === undefined
                ? 'Save it once, or no bill can be made'
                : 'Your GSTIN changed. Save it again, or no bill can be made',
            done: fits,
          },
        ];
      },
    },
    // Nothing stays open here: a bill is finished when it is made. Payments knows what is unpaid.
    async openItems() {
      return [];
    },
  });
}

export const billingDock = createBillingDock();
export { billingSyncKinds } from './offline';
