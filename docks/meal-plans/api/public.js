import { AppError } from '@flicker/station';
import { PERSONAL } from '@flicker/station/public';
import { guestCode } from './input';
import { findGuest, viewGuests } from './store';
/**
 * The guest's page, for whoever has its address. That may be a stranger, so it says nothing about the
 * person: no name, no number, no ids, and not what was paid.
 */
export function registerMealPlansPublicRoutes(app, deps, now) {
    app.get('/guests/:guest', async (c) => {
        const code = guestCode.safeParse(c.req.param('guest'));
        if (!code.success)
            throw new AppError('NOT_FOUND');
        const session = deps.getSession(c);
        const view = await deps.dataDb.withTenant(session, async (tx) => {
            const guest = await findGuest({ tx, session }, { code: code.data });
            if (guest === undefined)
                return undefined;
            return (await viewGuests({ tx, session, at: now() }, [guest]))[0];
        });
        if (view === undefined || view.deleted)
            throw new AppError('NOT_FOUND');
        c.header('Cache-Control', PERSONAL);
        return c.json({
            restaurant: deps.getPlace(c).restaurantName,
            plans: view.passes
                .filter((one) => ['running', 'paused', 'waiting'].includes(one.state))
                .map(({ name, meals, left, times, firstDay, lastDay, state }) => ({
                ...{ name, meals, left, times, firstDay, lastDay, state },
            })),
        });
    });
}
