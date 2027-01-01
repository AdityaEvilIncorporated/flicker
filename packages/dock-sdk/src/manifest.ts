import type { Database, TenantSession, Tx } from '@flicker/db';
import type { Callable, DockCallSet } from '@flicker/schemas';
import type { LargerBody, StationEnv } from '@flicker/station';
import type { LegalDetails } from '@flicker/station/legal';
import type { DinerVisit, OpenPlace } from '@flicker/station/public';
import type { Context, Handler, Hono } from 'hono';
import { z } from 'zod';
import type { DockOffer } from './calls';

export const DOCK_ID_RE = /^[a-z][a-z0-9-]{0,62}$/;
export const RESERVED_DOCK_IDS = new Set(['switches']);
const TABLE_NAME_RE = /^[a-z][a-z0-9_]*$/;
const IDENT_TOKEN_RE = /^[a-z][a-z0-9._-]{0,79}$/;
const SETTING_KEY_RE = /^[a-z][a-zA-Z0-9_]{0,62}$/;
const UNSAFE_NAME_CHARS_RE = /[&<>]/;

/** Required SQL table prefix for a dock id (`foo-bar` -> `dk_foo_bar_`). */
export function dockTablePrefix(id: string): string {
  return `dk_${id.replace(/-/g, '_')}_`;
}

export const dockSettingSchema = z
  .strictObject({
    label: z.string().trim().min(1).max(120),
    type: z.enum(['boolean', 'string', 'number']),
    default: z.union([z.boolean(), z.string(), z.number().finite()]),
  })
  .superRefine((setting, ctx) => {
    if (typeof setting.default !== setting.type) {
      ctx.addIssue({
        code: 'custom',
        path: ['default'],
        message: `Default value must be a ${setting.type}`,
      });
    }
  });

export type DockSetting = z.infer<typeof dockSettingSchema>;

export const setupQuestionSchema = z.strictObject({
  key: z.string().regex(SETTING_KEY_RE),
  prompt: z.string().trim().min(1).max(200),
  required: z.boolean().optional(),
  /** For a text setting that knows only these answers, in the words the owner reads. */
  choices: z
    .array(z.strictObject({ value: z.string().min(1), label: z.string().min(1).max(60) }))
    .min(2)
    .optional(),
});

export type SetupQuestion = z.infer<typeof setupQuestionSchema>;

export const dockManifestSchema = z
  .strictObject({
    id: z
      .string()
      .regex(DOCK_ID_RE, 'Dock id must be a lowercase slug')
      .refine((v) => !RESERVED_DOCK_IDS.has(v), 'Dock id is reserved'),
    number: z.number().int().positive(),
    name: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .refine((v) => !UNSAFE_NAME_CHARS_RE.test(v), 'Dock name must not contain &, <, or >'),
    screens: z.array(z.string().trim().min(1).max(80)),
    tables: z.array(z.string().regex(TABLE_NAME_RE, 'Invalid table name')),
    capabilities: z.strictObject({
      provides: z.array(z.string().regex(IDENT_TOKEN_RE)),
      requires: z.array(z.string().regex(IDENT_TOKEN_RE)),
    }),
    /** Docks it cannot work without. It is not `on` unless they are. */
    requiresDocks: z.array(z.string().regex(DOCK_ID_RE)),
    /** Docks it asks when they are there. Without them it works, with less. */
    usesDocks: z.array(z.string().regex(DOCK_ID_RE)).optional(),
    events: z.strictObject({
      sends: z.array(z.string().regex(IDENT_TOKEN_RE)),
      consumes: z.array(z.string().regex(IDENT_TOKEN_RE)),
    }),
    settings: z.record(z.string().regex(SETTING_KEY_RE), dockSettingSchema),
    setupQuestions: z.array(setupQuestionSchema).max(3, 'At most 3 setup questions are allowed'),
    offline: z.strictObject({
      mode: z.enum(['none', 'read', 'queue', 'full']),
      qrSupported: z.boolean(),
    }),
    behaviour: z.strictObject({
      alone: z.string().trim().min(1).max(240),
      whenOff: z.string().trim().min(1).max(240),
    }),
  })
  .superRefine((m, ctx) => {
    const prefix = dockTablePrefix(m.id);
    for (let i = 0; i < m.tables.length; i++) {
      const table = m.tables[i];
      if (table !== undefined && !table.startsWith(prefix)) {
        ctx.addIssue({
          code: 'custom',
          path: ['tables', i],
          message: `Table "${table}" must start with "${prefix}"`,
        });
      }
    }
    if (m.requiresDocks.includes(m.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['requiresDocks'],
        message: 'A dock cannot require itself',
      });
    }
    for (const used of m.usesDocks ?? []) {
      if (used !== m.id && !m.requiresDocks.includes(used)) continue;
      ctx.addIssue({
        code: 'custom',
        path: ['usesDocks'],
        message:
          used === m.id
            ? 'A dock cannot use itself'
            : `"${used}" is in requiresDocks, so leave it out of usesDocks`,
      });
    }
    const provided = new Set(m.capabilities.provides);
    if (provided.size !== m.capabilities.provides.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['capabilities', 'provides'],
        message: 'Duplicate provided capability',
      });
    }
    for (const req of m.capabilities.requires) {
      if (provided.has(req)) {
        ctx.addIssue({
          code: 'custom',
          path: ['capabilities', 'requires'],
          message: `A dock cannot require capability "${req}" that it provides`,
        });
      }
    }
  });

export type DockManifest = z.output<typeof dockManifestSchema>;

/** Open work reported by a dock before a restaurant turns it off. */
export interface DockOpenItem {
  readonly kind: string;
  readonly id: string;
  readonly label: string;
}

/**
 * What is open in a dock right now. `items` is newest first and may stop early; `total` counts all of them.
 * A bare list is accepted only when it is empty, so a cut-off list can never pass as complete.
 */
export type DockOpenItems =
  readonly [] | { readonly items: readonly DockOpenItem[]; readonly total: number };

export interface DockContext {
  readonly session: TenantSession;
  readonly dataDb: Database;
  readonly controlDb: Database;
}

/** Possible resolved states of a dock for one restaurant. */
export type DockState =
  'stopped' | 'unapproved' | 'off' | 'missing_dependency' | 'read_only' | 'on';

/** What one dock has open, as it says itself before it is turned off. */
export interface DockOpenWork {
  readonly dockId: string;
  readonly name: string;
  readonly items: readonly DockOpenItem[];
  /** Null when the dock failed to say. */
  readonly total: number | null;
}

/** Dependencies passed to a dock's route registrar when mounted by the host. */
export interface DockRouteDeps {
  /** Refuses a transaction inside another one, which would hold two connections (L-067). */
  readonly dataDb: Database;
  readonly getSession: (c: Context<StationEnv>) => TenantSession;
  readonly getState: (c: Context<StationEnv>) => DockState;
  /**
   * Gives the calls of another dock, for whoever sent this request. The manifest must name that dock.
   * Inside a transaction pass its `tx`: both docks' changes are then saved together or not at all.
   */
  readonly callDock: <S extends DockCallSet>(
    c: Context<StationEnv>,
    dockId: string,
    contract: S,
    tx?: Tx,
  ) => Callable<S>;
  /**
   * What every feature still has open at one outlet, also features that are off. It reads for itself,
   * so ask it outside a transaction.
   */
  readonly readOpenWork: (
    c: Context<StationEnv>,
    outletId: string,
  ) => Promise<readonly DockOpenWork[]>;
  /**
   * Whose food it is, as a bill must say it: the name guests know, and the legal details. Null until
   * the restaurant is approved and its owner has given them. They are in the other database, so ask
   * before opening a transaction (L-067). Diners' pages never show them.
   */
  readonly readBusiness: (c: Context<StationEnv>) => Promise<BusinessDetails | null>;
  /**
   * Since when this dock is read-only, or null while it is not. For a route in
   * `whenReadOnly.finishes` that could also begin something: let it finish only what is older.
   */
  readonly readOnlySince: (c: Context<StationEnv>) => Date | null;
}

export interface BusinessDetails extends LegalDetails {
  readonly name: string;
}

/** Pages anyone holding a printed code may open, or a locked kitchen screen. They can only read. */
export interface PublicRoutes {
  get(path: string, handler: Handler<StationEnv>): void;
}

export interface PublicRouteDeps {
  readonly dataDb: Database;
  readonly getSession: (c: Context<StationEnv>) => TenantSession;
  /** The scanned place. Its id is the dock's own: check that the dock knows it. */
  readonly getPlace: (c: Context<StationEnv>) => OpenPlace;
  /**
   * Our team has turned off ordering in the app (T-083). Refuse what a diner would send as a new
   * order. Everything else goes on: the menu, calls, and orders already sent.
   */
  readonly isOrderingStopped: (c: Context<StationEnv>) => boolean;
  /** Only for `whenReadOnly.publicPages`: begin nothing new from this page. */
  readonly isReadOnly: (c: Context<StationEnv>) => boolean;
}

export interface LockedRouteDeps {
  readonly dataDb: Database;
  readonly getSession: (c: Context<StationEnv>) => TenantSession;
}

export interface DeviceRouteDeps extends LockedRouteDeps {
  readonly getOutletId: (c: Context<StationEnv>) => string;
}

export interface DinerRouteDeps extends Omit<
  DockRouteDeps,
  'readOpenWork' | 'readBusiness' | 'readOnlySince'
> {
  /** The phone asking. Show only what belongs to this visit or its place. */
  readonly getVisit: (c: Context<StationEnv>) => DinerVisit;
  /**
   * Our team has turned off ordering in the app (T-083). Refuse what a diner would send as a new
   * order. Everything else goes on: the menu, calls, and orders already sent.
   */
  readonly isOrderingStopped: (c: Context<StationEnv>) => boolean;
}

export interface DockTickContext {
  /** One restaurant's rows, in one transaction. What it tells screens leaves once that is saved. */
  readonly tx: Tx;
  readonly session: TenantSession;
  readonly now: Date;
}

/** One thing to do before the first guest, as the owner's setup list shows it. */
export interface DockSetupStep {
  readonly title: string;
  /** What is there now, such as `64 items`, or what to do. */
  readonly detail: string;
  readonly done: boolean;
  /** The dock's own screen, with whatever follows it: `items` or `pad/practice`. */
  readonly screen: string;
  /** Left out of the list until the restaurant is approved. */
  readonly afterApproval?: boolean;
  /** Left out while our team has turned off ordering in the app: it could not be done. */
  readonly needsOrdering?: boolean;
}

export interface DockSetup {
  /**
   * The routes an owner may also use while their request waits, such as `POST /items` or
   * `PUT /items/:id`. Nothing here may sell, or show a guest anything. Every other route refuses them.
   */
  readonly routes: readonly string[];
  /** The dock's table that gets a row with each of these changes. It is limited until approval. */
  readonly changeLog?: string;
  readonly steps: (context: {
    readonly tx: Tx;
    readonly session: TenantSession;
    readonly states: Readonly<Record<string, DockState>>;
  }) => Promise<readonly DockSetupStep[]>;
}

/**
 * What a dock still does while it is read-only, because its trial ended or it is not paid for. Old
 * records can always be read. Nothing new may begin, or the dock would go on as if it were paid for.
 */
export interface DockWhenReadOnly {
  /**
   * The routes that only bring something open to its end, such as `POST /orders/:id/paid`, for staff
   * and for diners. Every other change is refused.
   */
  readonly finishes: readonly string[];
  /**
   * The public pages that someone with something open needs to get back to it, such as `GET /place`.
   * The others are closed, as when the dock is off. They ask `isReadOnly` and say so.
   */
  readonly publicPages?: readonly string[];
}

const ROUTE_RE = /^(GET|POST|PUT|PATCH|DELETE) \/([a-z-]+|:[a-zA-Z]+)?(\/([a-z-]+|:[a-zA-Z]+))*$/;

/** True when one of `routes` is this address, without its `/api/docks/<id>`. */
function isListed(routes: readonly string[], method: string, path: string): boolean {
  const asked = path.split('/');
  return routes.some((route) => {
    const [verb, pattern = ''] = route.split(' ');
    const parts = pattern.split('/');
    return (
      verb === method &&
      parts.length === asked.length &&
      parts.every((part, i) => (part.startsWith(':') ? asked[i] !== '' : part === asked[i]))
    );
  });
}

/** True when the dock lists this address in `setup.routes`. */
export const isSetupRoute = (dock: DockDefinition, method: string, path: string): boolean =>
  isListed(dock.setup?.routes ?? [], method, path);

/** True when the dock lists this address in `whenReadOnly.finishes`. */
export const isFinishingRoute = (dock: DockDefinition, method: string, path: string): boolean =>
  isListed(dock.whenReadOnly?.finishes ?? [], method, path);

/** True when the dock lists this address in `whenReadOnly.publicPages`. */
export const isOpenPublicPage = (dock: DockDefinition, method: string, path: string): boolean =>
  isListed(dock.whenReadOnly?.publicPages ?? [], method, path);

export interface DockDefinition {
  readonly manifest: DockManifest;
  /** For signed-in staff. Nobody else reaches these. */
  readonly registerRoutes: (app: Hono<StationEnv>, deps: DockRouteDeps) => void;
  /** At `/api/public/:code/docks/<id>`, kept by phones for a minute. */
  readonly registerPublicRoutes?: (app: PublicRoutes, deps: PublicRouteDeps) => void;
  /**
   * At `/api/locked/docks/<id>`, for a device marked as a kitchen screen while nobody is signed in.
   * Anyone who walks past can read it: no customer, no price, and nothing of another dock.
   */
  readonly registerLockedRoutes?: (app: PublicRoutes, deps: LockedRouteDeps) => void;
  /**
   * At `/api/locked/device/<id>`, for any shared device while nobody is signed in, such as how many slips
   * wait. Anyone who walks past can read it: numbers only, and no names.
   */
  readonly registerDeviceRoutes?: (app: PublicRoutes, deps: DeviceRouteDeps) => void;
  /** At `/api/visits/:visitId/docks/<id>`, for a phone with an open visit. */
  readonly registerDinerRoutes?: (app: Hono<StationEnv>, deps: DinerRouteDeps) => void;
  readonly openItems: (ctx: DockContext) => Promise<DockOpenItems>;
  /**
   * For a dock that only looks at what others hold, such as reports: an owner who chose no outlet sees
   * all of them together. Elsewhere such an owner is at the first outlet, so that whatever they add
   * belongs to one.
   */
  readonly acrossOutlets?: boolean;
  /**
   * Routes that take more than 64 KB, such as `/import`. Anyone can send that much before the server
   * knows who they are, so keep it as small as the route allows.
   */
  readonly largerBodies?: readonly LargerBody[];
  /** What other docks may ask this one, made with `answerCalls`. */
  readonly offers?: DockOffer;
  /**
   * For work that falls due by the clock. The server runs it every few seconds for each restaurant,
   * also after a restart, so what is due must be told from the database and not from memory.
   */
  readonly onTick?: (context: DockTickContext) => Promise<void>;
  /** What an owner prepares before opening. */
  readonly setup?: DockSetup;
  /** Left out, nothing at all can be changed while the dock is read-only. */
  readonly whenReadOnly?: DockWhenReadOnly;
}

/** Validates a dock manifest and returns a frozen dock definition. */
export function defineDock(definition: DockDefinition): DockDefinition {
  const manifest = dockManifestSchema.parse(definition.manifest);
  for (const route of definition.setup?.routes ?? []) {
    if (!ROUTE_RE.test(route)) throw new Error(`Not a setup route: ${route}`);
  }
  const { finishes = [], publicPages = [] } = definition.whenReadOnly ?? {};
  for (const route of [...finishes, ...publicPages]) {
    if (!ROUTE_RE.test(route)) throw new Error(`Not a route: ${route}`);
  }
  return Object.freeze({
    manifest: Object.freeze(manifest),
    registerRoutes: definition.registerRoutes,
    ...(definition.registerPublicRoutes !== undefined
      ? { registerPublicRoutes: definition.registerPublicRoutes }
      : {}),
    ...(definition.registerDinerRoutes !== undefined
      ? { registerDinerRoutes: definition.registerDinerRoutes }
      : {}),
    ...(definition.registerDeviceRoutes !== undefined
      ? { registerDeviceRoutes: definition.registerDeviceRoutes }
      : {}),
    ...(definition.registerLockedRoutes !== undefined
      ? { registerLockedRoutes: definition.registerLockedRoutes }
      : {}),
    openItems: definition.openItems,
    ...(definition.acrossOutlets !== undefined ? { acrossOutlets: definition.acrossOutlets } : {}),
    ...(definition.largerBodies !== undefined ? { largerBodies: definition.largerBodies } : {}),
    ...(definition.offers !== undefined ? { offers: definition.offers } : {}),
    ...(definition.onTick !== undefined ? { onTick: definition.onTick } : {}),
    ...(definition.setup !== undefined ? { setup: definition.setup } : {}),
    ...(definition.whenReadOnly !== undefined ? { whenReadOnly: definition.whenReadOnly } : {}),
  });
}
