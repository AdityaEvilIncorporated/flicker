import type { PublicRouteDeps, PublicRoutes } from '@flicker/dock-sdk';
import { AppError } from '@flicker/station';
import { PERSONAL } from '@flicker/station/public';
import { and, eq } from 'drizzle-orm';
import * as t from '../db/schema';
import { THEMES } from '../db/schema';
import { cardCode } from '../offline-bodies';
import { readGuestCard } from './guest-card';
import { WalletError } from './wallet/google';
import type { WalletPasses } from './wallet/passes';
import { logoPicture, stampsPicture } from './wallet/picture';

/** Pictures kept in memory, of about 40 kB each. */
const MOST_KEPT = 200;

/** The diner's card, for whoever has its address. */
export function registerPunchCardPublicRoutes(
  app: PublicRoutes,
  deps: PublicRouteDeps,
  now: () => Date,
  passes: WalletPasses,
): void {
  app.get('/cards/:card', async (c) => {
    const code = cardCode.safeParse(c.req.param('card'));
    if (!code.success) throw new AppError('NOT_FOUND');
    const session = deps.getSession(c);
    const card = await deps.dataDb.withTenant(session, (tx) =>
      readGuestCard(tx, session, { code: code.data }, now()),
    );
    if (card === undefined) throw new AppError('NOT_FOUND');
    c.header('Cache-Control', PERSONAL);
    return c.json({
      restaurant: deps.getPlace(c).restaurantName,
      card,
      wallet: passes.offeredBy(session.tenantId),
    });
  });

  /**
   * Puts the card at Google, and answers with the page where the guest adds it to their wallet. Asked for
   * again, it only brings the same pass up to date.
   */
  app.get('/cards/:card/wallet', async (c) => {
    const code = cardCode.safeParse(c.req.param('card'));
    const session = deps.getSession(c);
    if (!code.success || !passes.offeredBy(session.tenantId)) throw new AppError('NOT_FOUND');
    c.header('Cache-Control', PERSONAL);
    try {
      const url = await passes.add(deps.dataDb, session, {
        code: code.data,
        restaurant: deps.getPlace(c).restaurantName,
      });
      if (url === undefined) throw new AppError('NOT_FOUND');
      return c.json({ url });
    } catch (err) {
      // An answer and not an error of ours: the card itself works as before.
      if (err instanceof WalletError) return c.json({ url: null });
      throw err;
    }
  });

  /**
   * The pictures on a pass, which Google fetches. They show a number of stamps, and no guest's card. Only
   * those this restaurant's cards had at some time: drawing takes the server a moment, and anyone may ask.
   */
  const drawn = new Map<string, Uint8Array<ArrayBuffer>>();
  app.get('/wallet/:picture', async (c) => {
    const session = deps.getSession(c);
    const asked = /^(logo-)?([a-z]+)(?:-(\d{1,2})-(\d{1,2}))?\.png$/.exec(
      c.req.param('picture') ?? '',
    );
    const theme = THEMES.find((known) => known === asked?.[2]);
    const isLogo = asked?.[1] !== undefined;
    if (
      theme === undefined ||
      isLogo !== (asked?.[3] === undefined) ||
      !passes.offeredBy(session.tenantId)
    ) {
      throw new AppError('NOT_FOUND');
    }
    const [needed, stamps] = [Number(asked?.[3]), Number(asked?.[4])];
    if (!isLogo && stamps > needed) throw new AppError('NOT_FOUND');
    const r = t.rules;
    const [had] = await deps.dataDb.withTenant(session, (tx) =>
      tx
        .select({ id: r.id })
        .from(r)
        .where(
          and(
            eq(r.tenantId, session.tenantId),
            eq(r.theme, theme),
            isLogo ? undefined : eq(r.stampsNeeded, needed),
          ),
        )
        .limit(1),
    );
    if (had === undefined) throw new AppError('NOT_FOUND');
    const name = isLogo ? theme : `${theme}-${needed}-${stamps}`;
    const picture =
      drawn.get(name) ??
      new Uint8Array(isLogo ? logoPicture(theme) : stampsPicture(theme, needed, stamps));
    // The oldest goes first, so that they never fill the memory.
    drawn.set(name, picture);
    const [oldest] = drawn.keys();
    if (drawn.size > MOST_KEPT && oldest !== undefined) drawn.delete(oldest);
    c.header('Content-Type', 'image/png');
    c.header('Cache-Control', 'public, max-age=604800');
    return c.body(picture);
  });
}
