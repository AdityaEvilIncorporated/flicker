import { randomInt } from 'node:crypto';
import { control, type Database, type TenantSession, type Tx } from '@flicker/db';
import {
  KINDS,
  noteReply,
  noteReport,
  noteStop,
  sendDue,
  type Kind,
  type Outbox,
  type WhatsAppNumbers,
} from '@flicker/dock-follow-ups';
import { AppError, type SafeLogger } from '@flicker/station';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { aboutCode, GUEST_STOPPED, MetaError, type MetaService } from './meta';
import type { Heard } from './messages';
import type { Seal } from './seal';

const { tenants, whatsappAccounts: a, whatsappCounts: n } = control;
type Account = typeof a.$inferSelect;

const MINUTE = 60_000;
/** After WhatsApp refused one for a reason that is the account's. */
const PAUSE_MS = 60 * MINUTE;
const CHECK_FAILED_MS = 60 * MINUTE;
const CHECK_WAITING_MS = 30 * MINUTE;
const CHECK_READY_MS = 24 * 60 * MINUTE;

/** The first day of the month in India, when the count starts again. */
export const monthOf = (at: Date) =>
  `${new Date(at.getTime() + 330 * MINUTE).toISOString().slice(0, 7)}-01`;

export interface WhatsAppDesk extends WhatsAppNumbers {
  readonly meta: MetaService;
  /** Keeps the account that the owner chose at Meta, and sets it up there. */
  connect(
    tenantId: string,
    chosen: { readonly code: string; readonly businessId: string; readonly numberId: string },
  ): Promise<void>;
  /** What Meta told us. Safe to do again, and throws when something could not be kept. */
  heard(news: Heard): Promise<void>;
  whoIsConnected(): Promise<string[]>;
  /** Asks Meta how the account is, when it is time, and sends what is due. */
  work(tenantId: string, mayGoOn?: () => boolean): Promise<void>;
}

export interface DeskOptions {
  /** `flicker_jobs` on the control database. */
  readonly jobs: Database;
  readonly dataDb: Database;
  readonly meta: MetaService;
  readonly seal: Seal;
  /** Whether the restaurant has the feature on, and may still change things in it. */
  readonly isOn: (tenantId: string) => Promise<boolean>;
  readonly logger: SafeLogger;
  readonly now?: () => Date;
}

/**
 * Each restaurant's own WhatsApp number. Which restaurant a message from Meta is about is looked up
 * by the number only, never read from the message.
 */
export function createWhatsAppDesk({
  jobs,
  dataDb,
  meta,
  seal,
  isOn,
  logger,
  now = () => new Date(),
}: DeskOptions): WhatsAppDesk {
  const later = (ms: number) => new Date(now().getTime() + ms);
  const inOne = <T>(tenantId: string, work: (tx: Tx) => Promise<T>) =>
    jobs.withTenant({ tenantId }, work);
  const sealedFor = (tenantId: string, numberId: string, what: string) =>
    `${tenantId}:${numberId}:${what}`;

  const accountOf = (tenantId: string): Promise<Account | undefined> =>
    inOne(tenantId, async (tx) => {
      const [row] = await tx.select().from(a).where(eq(a.tenantId, tenantId));
      return row;
    });
  /** Only while it is still the same number: it may have been changed meanwhile. */
  const save = (
    { tenantId, numberId }: Pick<Account, 'tenantId' | 'numberId'>,
    changes: Partial<Account>,
  ) =>
    inOne(tenantId, async (tx) => {
      await tx
        .update(a)
        .set({ ...changes, updatedAt: now() })
        .where(and(eq(a.tenantId, tenantId), eq(a.numberId, numberId)));
    });
  const tokenOf = (account: Account) => {
    try {
      const { tenantId, numberId } = account;
      return seal.open(account.token, sealedFor(tenantId, numberId, 'token'));
    } catch {
      // The server has another key than when it was connected.
      throw new MetaError('account', 'access');
    }
  };

  /** Sets up whatever is missing at Meta, and notes how it is. Safe to do again at any time. */
  async function check(account: Account): Promise<void> {
    const { tenantId, businessId, numberId } = account;
    try {
      const token = tokenOf(account);
      const number = (await meta.numbers(businessId, token)).find((one) => one.id === numberId);
      if (number === undefined) throw new MetaError('account', 'number');
      await meta.subscribe(businessId, token);
      // A number that stays in the app on the phone is not registered here: that would end it there.
      if (!number.inApp && !number.registered) {
        const pin = seal.open(account.pin, sealedFor(tenantId, numberId, 'pin'));
        await meta.register(numberId, pin, token).catch((err: unknown) => {
          throw err instanceof MetaError && err.about !== 'unknown'
            ? new MetaError('account', err.about === 'account' ? err.problem : 'number')
            : err;
        });
      }
      const texts = { ...(await meta.texts(businessId, token)) };
      for (const kind of KINDS) {
        if (texts[kind] !== undefined) continue;
        texts[kind] = await meta.addText(businessId, kind, token).catch((err: unknown) => {
          if (err instanceof MetaError && ['text', 'guest'].includes(err.about)) return 'refused';
          throw err;
        });
      }
      const waits = KINDS.some((kind) => texts[kind] !== 'approved');
      await save(account, {
        ...{ status: 'ready', problem: null, texts, phone: number.phone, name: number.name },
        checkAt: later(waits ? CHECK_WAITING_MS : CHECK_READY_MS),
      });
    } catch (err) {
      if (!(err instanceof MetaError)) throw err;
      const checkAt = later(CHECK_FAILED_MS);
      // No answer says nothing about the account, so what is known stays.
      await save(
        account,
        err.about === 'unknown'
          ? { checkAt }
          : { status: 'failed', problem: err.problem, checkAt },
      );
    }
  }

  const pause = (account: Account, problem: string) =>
    save(account, { pausedUntil: later(PAUSE_MS), pausedFor: problem });

  function outboxOf(account: Account, restaurant: string): Outbox {
    const { tenantId, numberId } = account;
    const token = tokenOf(account);
    const month = monthOf(now());
    return {
      restaurant,
      kinds: KINDS.filter((kind) => account.texts[kind] === 'approved'),
      reserve: (ownLimit) =>
        inOne(tenantId, async (tx) => {
          // The row is locked until this is saved, so two runs at once cannot both take the last one.
          const { rowCount } = await tx.execute(sql`
            INSERT INTO whatsapp_counts AS c (tenant_id, month, sent)
            SELECT t.id, ${month}::date, 1 FROM tenants t
             WHERE t.id = ${tenantId} AND t.whatsapp_limit > 0
            ON CONFLICT (tenant_id, month) DO UPDATE SET sent = c.sent + 1
             WHERE c.sent < least(${ownLimit}::int, (SELECT t.whatsapp_limit FROM tenants t
                                                      WHERE t.id = ${tenantId}))`);
          return rowCount === 1;
        }),
      giveBack: () =>
        inOne(tenantId, async (tx) => {
          await tx
            .update(n)
            .set({ sent: sql`greatest(${n.sent} - 1, 0)` })
            .where(and(eq(n.tenantId, tenantId), eq(n.month, month)));
        }),
      send: (message) => meta.send(numberId, token, message),
    };
  }

  const byNumber = (numberId: string) =>
    jobs.withoutTenant((tx) => tx.select().from(a).where(eq(a.numberId, numberId)));
  const byBusiness = (businessId: string) =>
    jobs.withoutTenant((tx) => tx.select().from(a).where(eq(a.businessId, businessId)));

  return {
    meta,

    view: (tenantId) =>
      inOne(tenantId, async (tx) => {
        const at = now();
        const [tenant] = await tx
          .select({ limit: tenants.whatsappLimit })
          .from(tenants)
          .where(eq(tenants.id, tenantId));
        const [count] = await tx
          .select({ sent: n.sent })
          .from(n)
          .where(and(eq(n.tenantId, tenantId), eq(n.month, monthOf(at))));
        const [account] = await tx.select().from(a).where(eq(a.tenantId, tenantId));
        return {
          possible: true,
          limit: tenant?.limit ?? 0,
          sent: count?.sent ?? 0,
          number:
            account === undefined
              ? null
              : {
                  ...{ phone: account.phone, name: account.name, status: account.status },
                  problem:
                    account.problem ??
                    (account.pausedUntil !== null && account.pausedUntil > at
                      ? account.pausedFor
                      : null),
                  texts: account.texts,
                },
        };
      }),

    async connect(tenantId, { code, businessId, numberId }) {
      let token: string;
      let number;
      try {
        token = await meta.exchange(code);
        // The browser says which number. Only this token can show that it belongs to whoever chose it.
        number = (await meta.numbers(businessId, token)).find((one) => one.id === numberId);
      } catch (err) {
        if (err instanceof MetaError) throw new AppError('SERVICE_UNAVAILABLE');
        throw err;
      }
      if (number === undefined) throw new AppError('FORBIDDEN');
      const taken = await byNumber(numberId);
      if (taken.some((one) => one.tenantId !== tenantId)) throw new AppError('CONFLICT');
      const pin = String(randomInt(1_000_000)).padStart(6, '0');
      const before = await accountOf(tenantId);
      const values = {
        ...{ businessId, numberId, phone: number.phone, name: number.name },
        token: seal.close(token, sealedFor(tenantId, numberId, 'token')),
        // Connected again, the number keeps the PIN it was registered with.
        pin:
          before?.numberId === numberId
            ? before.pin
            : seal.close(pin, sealedFor(tenantId, numberId, 'pin')),
        ...{ status: 'starting' as const, problem: null, texts: {} },
        ...{ pausedUntil: null, pausedFor: null, checkAt: now(), updatedAt: now() },
        connectedAt: now(),
      };
      await inOne(tenantId, async (tx) => {
        await tx
          .insert(a)
          .values({ tenantId, ...values })
          .onConflictDoUpdate({ target: a.tenantId, set: values });
      });
      const account = await accountOf(tenantId);
      // What does not work now is tried again by the job.
      if (account !== undefined) await check(account);
    },

    async disconnect(tenantId) {
      const account = await accountOf(tenantId);
      if (account === undefined) return;
      await inOne(tenantId, async (tx) => {
        await tx
          .delete(a)
          .where(and(eq(a.tenantId, tenantId), eq(a.numberId, account.numberId)));
      });
      // Another restaurant may have a second number in the same account at Meta.
      if ((await byBusiness(account.businessId)).length > 0) return;
      try {
        await meta.unsubscribe(account.businessId, tokenOf(account));
      } catch {
        // We hold no token any more, and do nothing with what still comes.
      }
    },

    async heard({ reports, replies, stops, changed }) {
      let trouble: unknown;
      const accounts = new Map<string, Account | undefined>();
      const about = async (numberId: string) => {
        if (!accounts.has(numberId)) accounts.set(numberId, (await byNumber(numberId))[0]);
        return accounts.get(numberId);
      };
      /** One that cannot be kept must not hold up the others. */
      const each = async <T extends { numberId: string }>(
        all: readonly T[],
        work: (one: T, session: TenantSession, account: Account) => Promise<unknown>,
      ) => {
        for (const one of all) {
          try {
            const account = await about(one.numberId);
            if (account !== undefined) await work(one, { tenantId: account.tenantId }, account);
          } catch (err) {
            if (err instanceof AppError && err.code === 'NOT_FOUND') continue;
            trouble = err;
          }
        }
      };
      // First whoever wants no more messages.
      await each(stops, (one, session) => noteStop(dataDb, session, one.phone, now()));
      await each(replies, async (one, session) => {
        if ((await noteReply(dataDb, session, one, now())) === 'unmatched') {
          logger.warn('whatsapp.stop_unmatched');
        }
      });
      await each(reports, async ({ code, ...one }, session, account) => {
        const found = code === undefined ? undefined : aboutCode(code);
        const report = {
          ...one,
          ...(found !== undefined ? { problem: found.problem } : {}),
          stopped: code === GUEST_STOPPED,
        };
        // One that somebody sent in another way is not ours to judge by.
        if ((await noteReport(dataDb, session, report, now())) && found?.about === 'account') {
          await pause(account, found.problem);
        }
      });
      for (const businessId of changed) {
        try {
          for (const account of await byBusiness(businessId)) await save(account, { checkAt: now() });
        } catch (err) {
          trouble = err;
        }
      }
      if (trouble !== undefined) throw trouble;
    },

    async whoIsConnected() {
      const rows = await jobs.withoutTenant(async (tx) => {
        const all = await tx.select({ id: a.tenantId }).from(a);
        if (all.length === 0) return [];
        return tx
          .select({ id: tenants.id })
          .from(tenants)
          .where(
            and(
              eq(tenants.status, 'active'),
              inArray(
                tenants.id,
                all.map((one) => one.id),
              ),
            ),
          );
      });
      return rows.map((one) => one.id);
    },

    async work(tenantId, mayGoOn = () => true) {
      let account = await accountOf(tenantId);
      if (account !== undefined && account.checkAt <= now()) {
        await check(account);
        account = await accountOf(tenantId);
      }
      if (account?.status !== 'ready') return;
      if (account.pausedUntil !== null && account.pausedUntil > now()) return;
      const [tenant] = await inOne(tenantId, (tx) =>
        tx
          .select({ name: tenants.name, limit: tenants.whatsappLimit })
          .from(tenants)
          .where(eq(tenants.id, tenantId)),
      );
      if (tenant === undefined || tenant.limit === 0 || !(await isOn(tenantId))) return;
      let outbox: Outbox;
      try {
        outbox = outboxOf(account, tenant.name);
      } catch (err) {
        if (!(err instanceof MetaError)) throw err;
        await save(account, { status: 'failed', problem: err.problem });
        return;
      }
      const result = await sendDue({
        ...{ dataDb, session: { tenantId }, outbox, now, mayGoOn },
      });
      if (result.account !== undefined) {
        logger.warn('whatsapp.paused');
        await pause(account, result.account);
      } else if (result.sent > 0 && account.pausedFor !== null) {
        await save(account, { pausedUntil: null, pausedFor: null });
      }
      if (result.texts.length > 0) {
        const broken = Object.fromEntries(result.texts.map((kind: Kind) => [kind, 'refused']));
        // Asked again later, as WhatsApp can open a text again.
        await save(account, {
          texts: { ...account.texts, ...broken },
          checkAt: later(CHECK_FAILED_MS),
        });
      }
    },
  };
}

