import { control, data, type Database, type Tx } from '@flicker/db';
import type { DockDefinition, TenantSwitches } from '@flicker/dock-sdk';
import { FEATURES, featuresNeededBy, NAMED, recordId, SAID, typed } from '@flicker/schemas';
import {
  AppError,
  classifyError,
  createRateLimiter,
  readJson,
  type RateLimitOptions,
  type StationEnv,
} from '@flicker/station';
import type { AuthService } from '@flicker/station/auth';
import { changedFields, legalBody, logLegal, newestLegal, saveLegal } from '@flicker/station/legal';
import { readAllChosen, withDefaults } from '@flicker/station/settings';
import { getPrincipal, type OwnerPrincipal, type StaffService } from '@flicker/station/staff';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { BUSINESS_KINDS, KIND_IDS } from './kinds';

const { tenants, tenantMembers, signupRequests, priceList, authUsers, siteVersions } = control;

/** A person who was declined may ask again, but not for ever. */
const MAX_PER_PERSON = 5;

const name = typed(120, NAMED);
const requestBody = z.strictObject({
  /** Becomes the restaurant's id, so a request sent twice makes one restaurant. */
  id: recordId,
  restaurantName: name,
  city: typed(80, NAMED),
  contactName: name,
  contactPhone: z
    .string()
    .trim()
    .regex(/^\+?[0-9][0-9 -]{3,18}$/)
    .optional(),
  legal: legalBody,
  businessType: z.enum(KIND_IDS),
  dockIds: z.array(z.string().max(63)).max(FEATURES.length),
  /** The terms of service and the privacy policy. */
  agreed: z.literal(true),
  termsVersion: z
    .string()
    .regex(/^[1-9][0-9]*$/)
    .max(60),
  privacyVersion: z
    .string()
    .regex(/^[1-9][0-9]*$/)
    .max(60),
});
const answerBody = z.strictObject({
  /** The question the owner read, so that the answer cannot end up under a newer one. */
  question: z.string().max(500),
  answer: typed(1000, SAID, true),
});

export interface SignupOptions {
  readonly databases: {
    /** `flicker_auth` on the control database. */
    readonly signup: Database;
    readonly data: Database;
  };
  readonly auth: Pick<AuthService, 'readSession'>;
  readonly staff: Pick<StaffService, 'requireStaff'>;
  readonly docks: readonly DockDefinition[];
  /** How each dock stands for one restaurant, and whether ordering in the app is turned off for it. */
  readonly switches: (
    owner: OwnerPrincipal,
  ) => Promise<Pick<TenantSwitches, 'states' | 'orderingStoppedAt'>>;
  readonly requestRateLimit?: RateLimitOptions;
  readonly unauthRateLimit?: RateLimitOptions;
  readonly now?: () => number;
}

/** One line of the setup list. */
interface SetupTask {
  readonly href: string;
  readonly title: string;
  readonly detail: string;
  readonly done: boolean;
}
const counted = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

/** Features that are on sale, with what each costs a month. */
async function onSale(tx: Tx): Promise<Map<string, number>> {
  const rows = await tx
    .select({ dockId: priceList.dockId, pricePaise: priceList.pricePaise })
    .from(priceList)
    .where(eq(priceList.release, 'live'));
  return new Map(rows.map((r) => [r.dockId, r.pricePaise]));
}

/** Newest published version numbers for terms and privacy, reading only the granted columns. */
async function latestLegalVersions(
  tx: Tx,
): Promise<{ termsVersion: string | null; privacyVersion: string | null }> {
  const rows = await tx
    .select({
      page: siteVersions.page,
      number: sql<number>`max(${siteVersions.number})::int`,
    })
    .from(siteVersions)
    .where(inArray(siteVersions.page, ['terms', 'privacy']))
    .groupBy(siteVersions.page);
  const byPage = new Map(rows.map((r) => [r.page, r.number]));
  const terms = byPage.get('terms');
  const privacy = byPage.get('privacy');
  return {
    termsVersion: terms !== undefined ? String(terms) : null,
    privacyVersion: privacy !== undefined ? String(privacy) : null,
  };
}

/** The newest restaurant this person asked for or belongs to, with the request if it has one. */
async function newest(tx: Tx, userId: string) {
  const [found] = await tx
    .select({
      id: tenants.id,
      name: tenants.name,
      city: tenants.city,
      status: tenants.status,
      state: signupRequests.state,
      businessType: signupRequests.businessType,
      dockIds: signupRequests.dockIds,
      question: signupRequests.question,
      answer: signupRequests.answer,
      declineReason: signupRequests.declineReason,
    })
    .from(tenants)
    .innerJoin(
      tenantMembers,
      and(eq(tenantMembers.tenantId, tenants.id), eq(tenantMembers.userId, userId)),
    )
    .leftJoin(signupRequests, eq(signupRequests.tenantId, tenants.id))
    .orderBy(desc(tenants.createdAt))
    .limit(1);
  return found;
}

/**
 * `/api/signup*`: an owner asks for a restaurant and follows the answer. Who the owner is comes from
 * their email sign-in, and the database lets that sign-in touch only what is theirs.
 */
export function mountSignup(app: Hono<StationEnv>, options: SignupOptions): void {
  const { databases, auth, staff, docks, now = Date.now } = options;

  async function owner(c: Context<StationEnv>): Promise<{ userId: string }> {
    const session = await auth.readSession(c);
    if (session === null) throw new AppError('UNAUTHORIZED');
    // Not the team's sign-ins, and not from a till that many people use.
    if (session.accountKind !== 'owner' || session.sharedDevice) throw new AppError('FORBIDDEN');
    return { userId: session.userId };
  }

  app.get('/api/signup', async (c) => {
    const { userId } = await owner(c);
    const found = await databases.signup.withUser({ userId }, async (tx) => {
      const [user] = await tx
        .select({ email: authUsers.email })
        .from(authUsers)
        .where(eq(authUsers.id, userId));
      const [counted] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(tenants)
        .where(eq(tenants.createdBy, userId));
      const row = await newest(tx, userId);
      return {
        email: user?.email ?? '',
        row,
        details: row === undefined ? null : await newestLegal(tx, row.id),
        sale: await onSale(tx),
        count: counted?.count ?? 0,
        legal: await latestLegalVersions(tx),
      };
    });
    const { row } = found;
    const restaurant =
      row === undefined
        ? null
        : {
            id: row.id,
            name: row.name,
            city: row.city,
            // A restaurant the team made by hand has no request.
            state: row.status === 'active' ? 'approved' : (row.state ?? ('declined' as const)),
            status: row.status,
            businessType: row.businessType,
            dockIds: row.dockIds ?? [],
            question: row.question,
            answer: row.answer,
            declineReason: row.declineReason,
            legal: found.details,
          };
    return c.json({
      email: found.email,
      restaurant,
      canAskAgain: found.count < MAX_PER_PERSON,
      termsVersion: found.legal.termsVersion,
      privacyVersion: found.legal.privacyVersion,
      kinds: BUSINESS_KINDS,
      features: FEATURES.map((f) => ({
        dockId: f.dockId,
        name: f.name,
        needs: f.needs ?? [],
        /** Null: not on sale yet. */
        pricePaise: found.sale.get(f.dockId) ?? null,
      })),
    });
  });

  const requestUsers = new WeakMap<Request, string>();
  const userLimiter = (action: 'request' | 'answer' | 'legal') =>
    createRateLimiter({
      limit: 10,
      windowMs: 60 * 60_000,
      ...(options.now !== undefined ? { now: options.now } : {}),
      ...options.requestRateLimit,
      keyPrefix: `${options.requestRateLimit?.keyPrefix ?? 'signup'}:${action}`,
      keyGenerator: (c) => requestUsers.get(c.req.raw) ?? 'unknown',
    });
  const requestLimit = userLimiter('request');
  const answerLimit = userLimiter('answer');
  const legalLimit = userLimiter('legal');
  const unauthIpLimit = createRateLimiter({
    keyPrefix: 'signup:unauth',
    limit: 60,
    windowMs: 60 * 60_000,
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...options.unauthRateLimit,
  });

  async function limitOwner(
    c: Context<StationEnv>,
    limiter: MiddlewareHandler<StationEnv>,
  ): Promise<{ userId: string }> {
    let who: { userId: string };
    try {
      who = await owner(c);
    } catch (error) {
      if (error instanceof AppError && error.code === 'UNAUTHORIZED') {
        await unauthIpLimit(c, async () => {});
      }
      throw error;
    }
    requestUsers.set(c.req.raw, who.userId);
    try {
      await limiter(c, async () => {});
    } finally {
      requestUsers.delete(c.req.raw);
    }
    return who;
  }

  /** In the restaurant's own activity log. Call it only for a restaurant this person asked for. */
  const logFor = (
    userId: string,
    tenantId: string,
    what: 'change_asked' | 'changed',
    id: string,
    fields: string[],
  ) => {
    const actor: OwnerPrincipal = { kind: 'owner', role: 'owner', tenantId, userId };
    return databases.data.withTenant({ tenantId }, (tx) => logLegal(tx, actor, what, id, fields));
  };

  app.post('/api/signup/request', async (c) => {
    const { userId } = await limitOwner(c, requestLimit);
    const body = await readJson(c, requestBody);
    const id = body.id.toLowerCase();
    const replay = await databases.signup.withUser({ userId }, async (tx) => {
      // One at a time for each person, so that two requests sent together are counted.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`signup:${userId}`}, 0))`,
      );
      const mine = await tx
        .select({ id: tenants.id, status: tenants.status })
        .from(tenants)
        .where(eq(tenants.createdBy, userId));
      if (mine.some((t) => t.id === id)) return true;
      if (mine.some((t) => t.status === 'pending')) throw new AppError('CONFLICT');
      if (mine.length >= MAX_PER_PERSON) throw new AppError('FORBIDDEN');

      const legal = await latestLegalVersions(tx);
      if (legal.termsVersion === null || legal.privacyVersion === null) {
        throw new AppError('SERVICE_UNAVAILABLE');
      }
      if (
        body.termsVersion !== legal.termsVersion ||
        body.privacyVersion !== legal.privacyVersion
      ) {
        throw new AppError('CHANGED_MEANWHILE');
      }

      const sale = await onSale(tx);
      const wanted = new Set(body.dockIds);
      for (const dockId of body.dockIds) {
        for (const needed of featuresNeededBy(dockId)) wanted.add(needed);
      }
      if ([...wanted].some((dockId) => !sale.has(dockId))) throw new AppError('VALIDATION_FAILED');
      // Nothing on sale yet is no reason to turn someone away.
      if (wanted.size === 0 && sale.size > 0) throw new AppError('VALIDATION_FAILED');

      const [user] = await tx
        .select({ email: authUsers.email })
        .from(authUsers)
        .where(eq(authUsers.id, userId));
      if (user === undefined) throw new AppError('UNAUTHORIZED');
      // By hand, because Drizzle names every column and this role may fill only these.
      await tx.execute(
        sql`INSERT INTO tenants (id, name, city, created_by)
            VALUES (${id}, ${body.restaurantName}, ${body.city}, ${userId})`,
      );
      await tx.execute(
        sql`INSERT INTO tenant_members (tenant_id, user_id) VALUES (${id}, ${userId})`,
      );
      const docksAsked = FEATURES.filter((f) => wanted.has(f.dockId)).map((f) => f.dockId);
      await tx.execute(
        sql`INSERT INTO signup_requests
              (tenant_id, contact_name, contact_email, contact_phone, business_type, dock_ids,
               agreed_at, terms_version, privacy_version)
            VALUES (${id}, ${body.contactName}, ${user.email}, ${body.contactPhone ?? null},
                    ${body.businessType}, ${sql.param(docksAsked)}::text[],
                    ${new Date(now()).toISOString()}, ${legal.termsVersion}, ${legal.privacyVersion})`,
      );
      await saveLegal(tx, id, id, body.legal);
      return false;
    });
    if (!replay) {
      try {
        // Only now is it certain that the restaurant is this person's.
        await logFor(userId, id, 'changed', id, changedFields(null, body.legal));
      } catch (err) {
        // The request is saved, with its details and their time. Sending it again would not help.
        c.get('logger').error('http.error', { errorCode: classifyError(err).code });
      }
    }
    if (replay) c.header('X-Idempotent-Replay', 'true');
    return c.json({ id }, replay ? 200 : 201);
  });

  app.post('/api/signup/answer', async (c) => {
    const { userId } = await limitOwner(c, answerLimit);
    const { question, answer } = await readJson(c, answerBody);
    await databases.signup.withUser({ userId }, async (tx) => {
      const row = await newest(tx, userId);
      if (row?.state !== 'question' || row.status !== 'pending') {
        throw new AppError('CHANGED_MEANWHILE');
      }
      // One statement, so that a new question or a decision at this moment is not written over.
      const saved = await tx
        .update(signupRequests)
        .set({ answer, updatedAt: new Date(now()) })
        .where(
          and(
            eq(signupRequests.tenantId, row.id),
            eq(signupRequests.state, 'question'),
            eq(signupRequests.question, question),
          ),
        )
        .returning({ tenantId: signupRequests.tenantId });
      if (saved.length === 0) throw new AppError('CHANGED_MEANWHILE');
    });
    return c.json({ ok: true });
  });

  /** While the request waits. Once it is approved, the owner uses `/api/legal`. */
  app.post('/api/signup/legal', async (c) => {
    const { userId } = await limitOwner(c, legalLimit);
    const details = await readJson(c, legalBody);
    const id = c.get('recordId');
    if (id === undefined) throw new AppError('RECORD_ID_REQUIRED');
    const waiting = async (tx: Tx) => {
      const row = await newest(tx, userId);
      if (row?.status !== 'pending') throw new AppError('CHANGED_MEANWHILE');
      return row.id;
    };
    const { tenantId, fields } = await databases.signup.withUser({ userId }, async (tx) => {
      const found = await waiting(tx);
      return { tenantId: found, fields: changedFields(await newestLegal(tx, found), details) };
    });
    if (fields.length > 0) {
      await logFor(userId, tenantId, 'change_asked', id, fields);
      const changed = await databases.signup.withUser({ userId }, async (tx) => {
        if ((await waiting(tx)) !== tenantId) throw new AppError('CHANGED_MEANWHILE');
        return saveLegal(tx, tenantId, id, details);
      });
      if (changed.length > 0) await logFor(userId, tenantId, 'changed', id, changed);
    }
    return c.json({ ok: true });
  });

  /**
   * What to do before the first guest, for a request that waits too. Each feature that is on, or was
   * asked for, lists its own things to do, and asks its questions, at most three.
   * A question's answer is saved in the setting of the same name, with `PATCH /api/settings/:dockId`.
   */
  app.get(
    '/api/signup/setup',
    staff.requireStaff('docks.manage', { preparing: true }),
    async (c) => {
      const principal = getPrincipal(c);
      if (principal?.kind !== 'owner') throw new AppError('FORBIDDEN');
      const { tenantId } = principal;
      const waiting = principal.preparing !== undefined;
      const { states, orderingStoppedAt } = await options.switches(principal);
      const on = docks.filter((d) => states[d.manifest.id] === 'on');
      const restaurant = await databases.signup.withUser(
        { userId: principal.userId },
        async (tx) => {
          const [found] = await tx
            .select({ name: tenants.name })
            .from(tenants)
            .where(eq(tenants.id, tenantId));
          return found;
        },
      );
      const { chosen, listed, last, staffTask } = await databases.data.withTenant(
        { tenantId },
        async (tx) => {
          // A device belongs to an outlet, so a new restaurant gets its first one here.
          const [outlet] = await tx
            .select({ id: data.outlets.id })
            .from(data.outlets)
            .where(eq(data.outlets.tenantId, tenantId))
            .limit(1);
          if (outlet === undefined) {
            await tx
              .insert(data.outlets)
              .values({ tenantId, id: tenantId, name: restaurant?.name ?? 'Main outlet' })
              .onConflictDoNothing();
          }
          const listed: SetupTask[] = [];
          for (const { manifest, setup } of on) {
            const found = (await setup?.steps({ tx, session: { tenantId }, states })) ?? [];
            listed.push(
              ...found
                .filter((s) => !waiting || s.afterApproval !== true)
                .filter((s) => orderingStoppedAt === null || s.needsOrdering !== true)
                .map(({ screen, title, detail, done }) => {
                  return { href: `#/d/${manifest.id}/${screen}`, title, detail, done };
                }),
            );
          }
          const people = await tx.$count(
            data.staff,
            and(eq(data.staff.tenantId, tenantId), eq(data.staff.active, true)),
          );
          const staffTask: SetupTask = {
            href: '#/settings/staff',
            title: 'Add your staff',
            detail:
              people === 0 ? 'Each person gets their own PIN' : counted(people, 'person', 'people'),
            done: people > 0,
          };
          // Trying it all out comes last.
          const last = listed.filter((task) => task.href.endsWith('/practice'));
          return {
            chosen: await readAllChosen(tx, { tenantId }),
            listed,
            last,
            staffTask,
          };
        },
      );
      const steps = on
        .map(({ manifest }) => {
          const values: Readonly<Record<string, unknown>> = withDefaults(
            manifest,
            chosen.get(manifest.id) ?? {},
          );
          return {
            dockId: manifest.id,
            name: manifest.name,
            questions: manifest.setupQuestions.flatMap((q) => {
              const setting = manifest.settings[q.key];
              return setting === undefined
                ? []
                : [
                    {
                      key: q.key,
                      prompt: q.prompt,
                      choices: q.choices,
                      type: setting.type,
                      value: values[q.key],
                      answered: Object.hasOwn(chosen.get(manifest.id) ?? {}, q.key),
                    },
                  ];
            }),
          };
        })
        .filter((s) => s.questions.length > 0);
      const questions = steps.flatMap((s) => s.questions);
      const open = questions.filter((q) => !q.answered).length;
      const questionsTask: SetupTask = {
        href: '#/setup/questions',
        title: 'Answer a few questions',
        detail:
          open === 0
            ? 'You can change your answers any time'
            : `${counted(open, 'question', 'questions')} about ${steps.map((s) => s.name).join(', ')}`,
        done: open === 0,
      };
      const tasks = [
        ...listed.filter((task) => !last.includes(task)),
        ...(questions.length > 0 ? [questionsTask] : []),
        staffTask,
        ...last,
      ];
      return c.json({ restaurant: restaurant?.name ?? '', waiting, tasks, steps });
    },
  );
}
