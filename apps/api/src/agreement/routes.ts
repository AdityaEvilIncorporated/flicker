import { control, type Database, type Tx } from '@flicker/db';
import { FEATURES, LEGAL_PAGES, parseSiteText, recordId, type SitePage } from '@flicker/schemas';
import {
  AppError,
  classifyError,
  createRateLimiter,
  readJson,
  type RateLimitOptions,
  type StationEnv,
} from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import type { EmailAdapter } from '@flicker/station/auth';
import type { LiveHub } from '@flicker/station/live';
import { newestLegalRow } from '@flicker/station/legal';
import { getPrincipal, type OwnerPrincipal, type StaffService } from '@flicker/station/staff';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { totals } from '../admin/plan';
import { dayInIndia } from '../admin/billing';
import { readAccount } from '../dues';
import { agreementText } from './document';
import { newTexts } from './texts';

const {
  tenants,
  tenantPrices,
  tenantLegal,
  tenantDeals,
  tenantSetupPrices,
  tenantAgreements,
  siteVersions,
  signupRequests,
  authUsers,
} = control;

/** In the order they are printed. */
const PRINTED = ['terms', 'privacy', 'refunds', 'business'] as const satisfies readonly SitePage[];

const version = z.int().min(1);
const acceptBody = z.strictObject({
  agreed: z.literal(true),
  /** What was on the owner's screen, so that nobody agrees to something they have not seen. */
  seen: z.uuid(),
  /** The same for the setup cost. Null: none was ever set. */
  seenSetup: z.uuid().nullable().default(null),
  /** The same for what our team wrote, and for the restaurant's own details. */
  seenDeal: z.uuid().nullable().default(null),
  seenLegal: z.uuid().optional(),
  terms: version,
  privacy: version,
  refunds: version.nullable(),
});

export interface AgreementOptions {
  readonly databases: {
    /** `flicker_auth` on the control database. */
    readonly signup: Database;
    /** `flicker_app`, for the words of the published texts, which were public. */
    readonly control: Database;
    readonly data: Database;
  };
  readonly staff: Pick<StaffService, 'requireStaff'>;
  /** Other screens learn that the features work now. */
  readonly live?: Pick<LiveHub, 'publish'>;
  readonly mail?: EmailAdapter;
  readonly name?: string;
  readonly emailRateLimit?: RateLimitOptions;
  readonly now?: () => number;
}

type Versions = Readonly<Record<SitePage, number | null>>;

async function newestVersions(tx: Tx): Promise<Versions> {
  const rows = await tx
    .select({ page: siteVersions.page, number: sql<number>`max(${siteVersions.number})::int` })
    .from(siteVersions)
    .groupBy(siteVersions.page);
  const of = (page: SitePage) => rows.find((r) => r.page === page)?.number ?? null;
  return {
    terms: of('terms'),
    privacy: of('privacy'),
    refunds: of('refunds'),
    business: of('business'),
  };
}

/** What stands there now: the features, the total, and the row that says how far it goes. */
async function readOffer(tx: Tx, tenantId: string) {
  const line = {
    id: tenantPrices.id,
    dockId: tenantPrices.dockId,
    kind: tenantPrices.kind,
    pricePaise: tenantPrices.pricePaise,
    trialEndsAt: tenantPrices.trialEndsAt,
  };
  const mine = eq(tenantPrices.tenantId, tenantId);
  // One statement, so that a change at this moment is either all in it or not at all.
  const newest = tx
    .selectDistinctOn([tenantPrices.dockId], {
      ...line,
      last: sql<string>`(SELECT p.id FROM tenant_prices p WHERE p.tenant_id = ${tenantId}
                          ORDER BY p.created_at DESC, p.id DESC LIMIT 1)`.as('last'),
    })
    .from(tenantPrices)
    .where(mine)
    .orderBy(tenantPrices.dockId, desc(tenantPrices.createdAt), desc(tenantPrices.id));
  const rows = await newest;
  const lines = rows.filter((r) => r.kind !== 'removed');
  const [first] = rows;
  if (first === undefined || lines.length === 0) return undefined;
  const { nowPaise, afterTrialsPaise } = totals(lines);
  const features = FEATURES.flatMap((f): control.AgreedFeature[] => {
    const found = lines.find((l) => l.dockId === f.dockId);
    if (found === undefined || found.kind === 'removed') return [];
    const { kind, trialEndsAt } = found;
    return [
      { dock: f.dockId, name: f.name, kind, trialEndsAt: trialEndsAt?.toISOString() ?? null },
    ];
  });
  // A change between the two readings is refused by the database when the yes is saved.
  const [setup] = await tx
    .select({ id: tenantSetupPrices.id, pricePaise: tenantSetupPrices.pricePaise })
    .from(tenantSetupPrices)
    .where(eq(tenantSetupPrices.tenantId, tenantId))
    .orderBy(desc(tenantSetupPrices.createdAt), desc(tenantSetupPrices.id))
    .limit(1);
  const [deal] = await tx
    .select({ id: tenantDeals.id, signatory: tenantDeals.signatory, notes: tenantDeals.notes })
    .from(tenantDeals)
    .where(eq(tenantDeals.tenantId, tenantId))
    .orderBy(desc(tenantDeals.createdAt), desc(tenantDeals.id))
    .limit(1);
  return {
    priceId: first.last,
    features,
    monthPaise: nowPaise,
    afterTrialsPaise,
    setupId: setup?.id ?? null,
    setupPaise: setup?.pricePaise ?? 0,
    deal: deal ?? null,
  };
}

/** An agreement with the legal details it names, for this restaurant only. */
function agreements(tx: Tx, tenantId: string, id?: string) {
  return tx
    .select({
      id: tenantAgreements.id,
      priceId: tenantAgreements.priceId,
      setupId: tenantAgreements.setupId,
      dealId: tenantAgreements.dealId,
      acceptedAt: tenantAgreements.createdAt,
      acceptedEmail: tenantAgreements.acceptedEmail,
      features: tenantAgreements.features,
      monthPaise: tenantAgreements.monthPaise,
      afterTrialsPaise: tenantAgreements.afterTrialsPaise,
      setupPaise: tenantAgreements.setupPaise,
      versions: {
        terms: tenantAgreements.termsVersion,
        privacy: tenantAgreements.privacyVersion,
        refunds: tenantAgreements.refundsVersion,
        business: tenantAgreements.businessVersion,
      },
      legal: {
        legalName: tenantLegal.legalName,
        address: tenantLegal.address,
        gstin: tenantLegal.gstin,
        fssai: tenantLegal.fssai,
      },
      deal: { signatory: tenantDeals.signatory, notes: tenantDeals.notes },
    })
    .from(tenantAgreements)
    .innerJoin(
      tenantLegal,
      and(
        eq(tenantLegal.tenantId, tenantAgreements.tenantId),
        eq(tenantLegal.id, tenantAgreements.legalId),
      ),
    )
    .leftJoin(
      tenantDeals,
      and(
        eq(tenantDeals.tenantId, tenantAgreements.tenantId),
        eq(tenantDeals.id, tenantAgreements.dealId),
      ),
    )
    .where(
      and(
        eq(tenantAgreements.tenantId, tenantId),
        id !== undefined ? eq(tenantAgreements.id, id) : undefined,
      ),
    )
    .orderBy(desc(tenantAgreements.createdAt), desc(tenantAgreements.id));
}

const emailOf = async (tx: Tx, userId: string): Promise<string> => {
  const [user] = await tx
    .select({ email: authUsers.email })
    .from(authUsers)
    .where(eq(authUsers.id, userId));
  if (user === undefined) throw new AppError('UNAUTHORIZED');
  return user.email;
};

/**
 * `/api/agreement*`: what the owner is asked to agree to, their yes, and every yes so far. Only for
 * an owner signed in with their own email: a PIN on a shared device does not say which person it is.
 */
export function mountAgreement(app: Hono<StationEnv>, options: AgreementOptions): void {
  const { databases, staff, now } = options;
  const product = options.name ?? 'Flicker';

  function ownerOf(c: Context<StationEnv>): OwnerPrincipal {
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    if (principal.kind !== 'owner') throw new AppError('FORBIDDEN');
    return principal;
  }
  /** As the signed-in person, whose own restaurants are all the database shows. */
  const asOwner = <T>({ userId }: OwnerPrincipal, work: (tx: Tx) => Promise<T>) =>
    databases.signup.withUser({ userId }, work);

  app.get('/api/agreement', staff.requireStaff(), async (c) => {
    const owner = ownerOf(c);
    const { tenantId } = owner;
    return c.json(
      await asOwner(owner, async (tx) => {
        const offer = await readOffer(tx, tenantId);
        const rows = await agreements(tx, tenantId);
        const legal = await newestLegalRow(tx, tenantId);
        const [asked] = await tx
          .select({
            at: signupRequests.agreedAt,
            terms: signupRequests.termsVersion,
            privacy: signupRequests.privacyVersion,
          })
          .from(signupRequests)
          .where(eq(signupRequests.tenantId, tenantId));
        const [last] = rows;
        const { setup } = await readAccount(tx, tenantId, (now ?? Date.now)());
        const texts = last === undefined ? [] : await newTexts(tx, last.versions);
        const newPrice =
          offer !== undefined &&
          (offer.priceId !== last?.priceId ||
            offer.setupId !== last.setupId ||
            (offer.deal?.id ?? null) !== last.dealId);
        const waiting = offer !== undefined && (newPrice || texts.length > 0);
        const today = dayInIndia((now ?? Date.now)());
        return {
          /**
           * The owner's app shows nothing else until they agree: before the first yes, and from the day
           * new texts start. Staff go on serving with new texts; before the first yes nothing works.
           */
          mustAgree: waiting && (last === undefined || texts.some((t) => t.startsOn <= today)),
          offer: waiting
            ? {
                seen: offer.priceId,
                seenSetup: offer.setupId,
                seenDeal: offer.deal?.id ?? null,
                seenLegal: legal?.id ?? null,
                features: offer.features,
                monthPaise: offer.monthPaise,
                afterTrialsPaise: offer.afterTrialsPaise,
                setupPaise: offer.setupPaise,
                setupPaidPaise: setup.paidPaise,
                versions: await newestVersions(tx),
                legal: legal?.details ?? null,
                deal: offer.deal && { signatory: offer.deal.signatory, notes: offer.deal.notes },
                newPrice,
                texts,
                /**
                 * What was agreed to last, to show both totals. The setup cost is what counts now: one
                 * that was taken away and set again is asked for anew.
                 */
                was: last
                  ? {
                      features: last.features,
                      monthPaise: last.monthPaise,
                      setupPaise: setup.paise,
                    }
                  : null,
              }
            : null,
          entries: rows,
          /** The yes to the texts when asking for the restaurant. */
          signup:
            asked?.at && asked.terms !== null && asked.privacy !== null
              ? { at: asked.at, terms: Number(asked.terms), privacy: Number(asked.privacy) }
              : null,
        };
      }),
    );
  });

  /** One published version, in the words it had. */
  app.get('/api/agreement/texts/:page/:number', staff.requireStaff(), async (c) => {
    ownerOf(c);
    const page = LEGAL_PAGES.find((p) => p === c.req.param('page'));
    const number = z.coerce.number().int().min(1).max(1_000_000).safeParse(c.req.param('number'));
    if (page === undefined || !number.success) throw new AppError('NOT_FOUND');
    const found = await databases.control.withoutTenant(async (tx) => {
      const [row] = await tx
        .select({ body: siteVersions.body, publishedAt: siteVersions.publishedAt })
        .from(siteVersions)
        .where(and(eq(siteVersions.page, page), eq(siteVersions.number, number.data)));
      return row;
    });
    if (found === undefined) throw new AppError('NOT_FOUND');
    return c.json({
      number: number.data,
      publishedAt: found.publishedAt,
      blocks: parseSiteText(found.body),
    });
  });

  app.post('/api/agreement', staff.requireStaff(), async (c) => {
    const owner = ownerOf(c);
    const { tenantId, userId } = owner;
    const body = await readJson(c, acceptBody);
    const id = c.get('recordId');
    if (id === undefined) throw new AppError('RECORD_ID_REQUIRED');

    const saved = await asOwner(owner, async (tx) => {
      // One at a time, so that a yes sent twice from two screens is one entry.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`agreement:${tenantId}`}, 0))`,
      );
      const rows = await agreements(tx, tenantId);
      if (rows.some((r) => r.id === id)) return false;
      // The same yes from another screen.
      const [last] = rows;
      if (
        last?.priceId === body.seen &&
        last.setupId === body.seenSetup &&
        last.dealId === body.seenDeal &&
        (last.versions.terms ?? 0) >= body.terms &&
        (last.versions.privacy ?? 0) >= body.privacy &&
        (last.versions.refunds ?? 0) >= (body.refunds ?? 0)
      ) {
        return false;
      }

      const offer = await readOffer(tx, tenantId);
      const versions = await newestVersions(tx);
      if (offer === undefined || versions.terms === null || versions.privacy === null) {
        throw new AppError('SERVICE_UNAVAILABLE');
      }
      if (
        offer.priceId !== body.seen ||
        offer.setupId !== body.seenSetup ||
        (offer.deal?.id ?? null) !== body.seenDeal ||
        versions.terms !== body.terms ||
        versions.privacy !== body.privacy ||
        versions.refunds !== body.refunds
      ) {
        throw new AppError('CHANGED_MEANWHILE');
      }
      const legal = await newestLegalRow(tx, tenantId);
      // An agreement has to say with whom.
      if (legal === undefined) throw new AppError('VALIDATION_FAILED');
      if (body.seenLegal !== undefined && body.seenLegal !== legal.id) {
        throw new AppError('CHANGED_MEANWHILE');
      }
      const { deal, ...price } = offer;
      await tx.insert(tenantAgreements).values({
        tenantId,
        id,
        acceptedBy: userId,
        acceptedEmail: await emailOf(tx, userId),
        ...price,
        dealId: deal?.id ?? null,
        termsVersion: versions.terms,
        privacyVersion: versions.privacy,
        refundsVersion: versions.refunds,
        businessVersion: versions.business,
        legalId: legal.id,
      });
      return true;
    });
    if (saved) {
      options.live?.publish(tenantId, { kind: 'switches' });
      try {
        // The other database, so not in the same transaction (L-067). The agreement itself is the
        // record; this entry only shows it among the restaurant's other changes.
        await databases.data.withTenant({ tenantId }, (tx) =>
          recordActivity(tx, owner, { action: 'agreement.accepted', recordId: id }),
        );
      } catch (err) {
        c.get('logger').error('http.error', { errorCode: classifyError(err).code });
      }
    } else {
      c.header('X-Idempotent-Replay', 'true');
    }
    return c.json({ ok: true });
  });

  /** The whole of one agreement as text, with the words of its own versions. */
  async function readDocument(owner: OwnerPrincipal, id: string) {
    const { tenantId, userId } = owner;
    const { found, restaurant, email } = await asOwner(owner, async (tx) => ({
      found: (await agreements(tx, tenantId, id))[0],
      restaurant: (
        await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId))
      )[0],
      email: await emailOf(tx, userId),
    }));
    if (found === undefined || restaurant === undefined) throw new AppError('NOT_FOUND');
    const wanted = PRINTED.flatMap((page) => {
      const number = found.versions[page];
      return number === null ? [] : [{ page, number }];
    });
    const v = siteVersions;
    const bodies = await databases.control.withoutTenant((tx) =>
      tx
        .select({ page: v.page, number: v.number, body: v.body })
        .from(v)
        .where(or(...wanted.map((w) => and(eq(v.page, w.page), eq(v.number, w.number))))),
    );
    const texts = wanted.map((w) => {
      const text = bodies.find((b) => b.page === w.page);
      // Never a document with a text left out.
      if (text === undefined) throw new AppError('INTERNAL_ERROR');
      return text;
    });
    return {
      email,
      acceptedAt: found.acceptedAt,
      text: agreementText({ ...found, product, restaurant: restaurant.name, texts }),
    };
  }

  app.get('/api/agreement/:id/file', staff.requireStaff(), async (c) => {
    const { text, acceptedAt } = await readDocument(ownerOf(c), recordId.parse(c.req.param('id')));
    const day = new Date(acceptedAt.getTime() + 5.5 * 60 * 60_000).toISOString().slice(0, 10);
    // The mark at the start tells older programs that it is UTF-8, or ₹ and Indian names break.
    return c.body(`\uFEFF${text.replace(/\n/g, '\r\n')}`, 200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="agreement-${day}.txt"`,
      'Cache-Control': 'no-store',
    });
  });

  const senders = new WeakMap<Request, string>();
  // The mail service allows only so many a day, and sign-in codes need them.
  const emailLimit = createRateLimiter({
    limit: 5,
    windowMs: 24 * 60 * 60_000,
    ...(now !== undefined ? { now } : {}),
    ...options.emailRateLimit,
    keyPrefix: 'agreement:email',
    keyGenerator: (c) => senders.get(c.req.raw) ?? 'unknown',
  });
  /** To the address the owner signs in with. There is no other to choose. */
  app.post(
    '/api/agreement/:id/email',
    staff.requireStaff(),
    async (c, next) => {
      senders.set(c.req.raw, ownerOf(c).userId);
      await next();
    },
    emailLimit,
    async (c) => {
      const { email, text } = await readDocument(ownerOf(c), recordId.parse(c.req.param('id')));
      try {
        if (options.mail === undefined) throw new Error('No mail service');
        await options.mail.send({ to: email, subject: `${product}: your agreement`, text });
      } catch {
        // The mail service's words may name the address (L-039).
        throw new AppError('SERVICE_UNAVAILABLE');
      }
      return c.json({ ok: true });
    },
  );
}
