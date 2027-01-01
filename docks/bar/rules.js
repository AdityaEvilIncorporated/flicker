/** What may be sold when, and how bottles and pegs add up. Used by the server and by devices. */
export const KINDS = ['spirit', 'beer', 'wine', 'other'];
export const METHODS = ['cash', 'upi', 'card'];
export const MOST_DRINKS = 300;
export const MOST_SIZES = 8;
/** What one tab can hold, so that its bill stays readable. */
export const MOST_LINES = 200;
const DAY = 24 * 60;
const INDIA_MS = 330 * 60_000;
const MINUTE_MS = 60_000;
/** The day in India, its weekday and the minute of that day. */
function indiaTime(at) {
    const there = new Date(at.getTime() + INDIA_MS);
    return {
        day: there.toISOString().slice(0, 10),
        weekday: there.getUTCDay(),
        minute: there.getUTCHours() * 60 + there.getUTCMinutes(),
    };
}
/**
 * Whether alcohol may be sold at this moment. A dry day is the whole day in India from midnight, so
 * it also ends an evening that began the day before.
 */
export function sellingAt(hours, dryDays, at) {
    const { day, weekday, minute } = indiaTime(at);
    const dry = dryDays.find((one) => one.day === day);
    if (dry !== undefined)
        return { open: false, why: 'dry_day', name: dry.name };
    const lengthOf = ({ from, to }) => (to > from ? to - from : to + DAY - from);
    const left = [
        { span: hours[weekday], since: minute },
        { span: hours[(weekday + 6) % 7], since: minute + DAY },
    ].flatMap(({ span, since }) => {
        if (!span || since < span.from || since >= span.from + lengthOf(span))
            return [];
        return [span.from + lengthOf(span) - since];
    });
    if (left.length === 0)
        return { open: false, why: 'closed_hours' };
    const start = Math.floor(at.getTime() / MINUTE_MS) * MINUTE_MS;
    let until = start + Math.max(...left) * MINUTE_MS;
    const midnight = Date.parse(`${day}T00:00:00Z`) - INDIA_MS + DAY * MINUTE_MS;
    const nextDay = new Date(midnight + INDIA_MS).toISOString().slice(0, 10);
    if (until > midnight && dryDays.some((one) => one.day === nextDay))
        until = midnight;
    return { open: true, until: new Date(until) };
}
export const openMl = ({ ml, closedBottles }, bottleMl) => ml - closedBottles * bottleMl;
/**
 * What pouring `count` times `ml` does. Something as big as a whole bottle goes out closed. Anything
 * smaller comes from the open bottle, and the next one is opened when that runs out.
 */
export function pour(now, bottleMl, ml, count) {
    const needed = ml * count;
    if (ml === bottleMl) {
        const closed = Math.min(count, Math.max(0, now.closedBottles));
        return { ml: -needed, closedBottles: closed === 0 ? 0 : -closed, opened: 0 };
    }
    const missing = needed - Math.max(0, openMl(now, bottleMl));
    const opened = missing <= 0 ? 0 : Math.min(Math.ceil(missing / bottleMl), Math.max(0, now.closedBottles));
    return { ml: -needed, closedBottles: opened === 0 ? 0 : -opened, opened };
}
/** "4 bottles and 450 ml open" */
export function bottlesText(now, bottleMl) {
    const open = openMl(now, bottleMl);
    const parts = [];
    if (now.closedBottles !== 0 || open === 0) {
        parts.push(now.closedBottles === 1 ? '1 bottle' : `${now.closedBottles} bottles`);
    }
    if (open !== 0)
        parts.push(`${mlText(open)} open`);
    return parts.join(' and ');
}
export const mlText = (ml) => `${ml < 0 ? '−' : ''}${Math.abs(ml).toLocaleString('en-IN')} ml`;
