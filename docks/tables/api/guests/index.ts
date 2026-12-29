import type { DockRouteDeps } from '@flicker/dock-sdk';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { can, getPrincipal, requirePermission, type Permission } from '@flicker/station/staff';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { closeIssue, openIssues, saveIssue } from '../issues';
import type { StaffDoing } from '../parties';
import { refuse } from '../store';
import { addGuestInput, closeGuestInput, dayInput, issueInput, seatGuestInput } from './input';
import { addGuest, arrive, closeGuest, loadGuests, seatGuest } from './store';

/** As `save` in `../index`: one change, saved whole and once. */
export type Save = <T extends object>(
  c: Context<StationEnv>,
  locks: { readonly sittings: readonly string[] },
  request: unknown,
  work: (doing: StaffDoing) => Promise<T>,
) => Promise<Response>;

/** For what two kinds of people do, such as waiters and cooks. */
function anyOf(...permissions: Permission[]): MiddlewareHandler<StationEnv> {
  return async (c, next) => {
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    if (!permissions.some((p) => can(principal.role, p))) throw new AppError('FORBIDDEN');
    await next();
  };
}

const NOTHING = { sittings: [] };

export function registerGuestRoutes(
  app: Hono<StationEnv>,
  deps: DockRouteDeps,
  {
    save,
    idParam,
    now,
  }: {
    readonly save: Save;
    readonly idParam: (c: Context<StationEnv>) => string;
    readonly now: () => Date;
  },
): void {
  /** Whoever keeps customer records: waiters, cashiers, managers and owners. */
  const mayKeep = requirePermission('customers.use');
  const mayServe = requirePermission('tables.serve');

  // The waitlist and reservations

  app.get('/guests', mayKeep, async (c) => {
    const at = now();
    // Today in India, unless another day is asked for.
    const today = new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 10);
    const day = dayInput.safeParse(c.req.query('day') ?? today);
    if (!day.success) throw new AppError('VALIDATION_FAILED');
    const session = deps.getSession(c);
    const found = await deps.dataDb.withTenant(session, (tx) =>
      loadGuests(tx, session, day.data, at),
    );
    return c.json({ day: day.data, ...found });
  });

  app.post('/guests', mayKeep, async (c) => {
    const input = await readJson(c, addGuestInput);
    // What is remembered of a request never holds the name or number, not even scrambled.
    const { id, guests, bookedFor, tableIds } = input;
    return save(c, NOTHING, { id, guests, bookedFor, tableIds }, (doing) => addGuest(doing, input));
  });

  app.post('/guests/:id/arrive', mayKeep, async (c) => {
    const id = idParam(c);
    return save(c, NOTHING, null, async (doing) => {
      await arrive(doing, id);
      return { guestId: id };
    });
  });

  app.post('/guests/:id/close', mayKeep, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, closeGuestInput);
    return save(c, NOTHING, input, async (doing) => {
      await closeGuest(doing, id, input.as);
      return { guestId: id };
    });
  });

  app.post('/guests/:id/seat', mayServe, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, seatGuestInput);
    return save(c, { sittings: [input.id] }, input, async (doing) => {
      await seatGuest(doing, id, input);
      return { guestId: id, sittingId: input.id };
    });
  });

  // Problems at a table

  app.get('/issues', anyOf('orders.take', 'kitchen.status'), async (c) => {
    const session = deps.getSession(c);
    const issues = await deps.dataDb.withTenant(session, (tx) => openIssues(tx, session));
    return c.json({ issues });
  });

  app.post('/sittings/:id/issues', requirePermission('orders.take'), async (c) => {
    const sittingId = idParam(c);
    const input = await readJson(c, issueInput);
    return save(c, { sittings: [sittingId] }, input, async (doing) => {
      const { tx, session, principal, changeId } = doing;
      const problem = await saveIssue(tx, session, {
        changeId,
        issueId: input.id,
        sittingId,
        kind: input.kind,
        orderId: null,
        lineId: null,
        note: input.note,
        reportedBy: principal.kind === 'staff' ? principal.staffId : null,
      });
      if (problem !== undefined) refuse(problem);
      return { issueId: input.id };
    });
  });

  app.post('/issues/:id/close', anyOf('tables.serve', 'kitchen.status'), async (c) => {
    const issueId = idParam(c);
    return save(c, NOTHING, null, async ({ tx, session, principal, changeId }) => {
      const staffId = principal.kind === 'staff' ? principal.staffId : null;
      await closeIssue(tx, session, { changeId, issueId, staffId });
      return { issueId };
    });
  });
}
