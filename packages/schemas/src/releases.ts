/** `soon`: nobody gets it. `beta`: only from a superadmin. `live`: anyone can ask for it. */
export type Release = 'soon' | 'beta' | 'live';

const CHECK = 'Waits until a CA or a lawyer has looked at it';

/** Finished, but not for everyone yet, with the reason our team reads. A superadmin may decide otherwise. */
const WAITS: Readonly<Record<string, string>> = {
  outlets: 'Waits until version 1.3 has run well for some days',
  games: CHECK,
  bar: CHECK,
  'meal-plans': CHECK,
  catering: CHECK,
};

/** Why this feature waits, unless someone decided otherwise. */
export const whyItWaits = (dockId: string): string | undefined => WAITS[dockId];

/** How a feature stands until a superadmin says something else. */
export const firstRelease = (dockId: string): Release => (WAITS[dockId] ? 'soon' : 'live');
