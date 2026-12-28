import type { Database, TenantSession } from '@flicker/db';
import type { StationEnv } from '@flicker/station';
import type { DinerVisit, OpenPlace } from '@flicker/station/public';
import type { Context, Handler, Hono } from 'hono';
import { z } from 'zod';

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
    requiresDocks: z.array(z.string().regex(DOCK_ID_RE)),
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
export type DockState = 'stopped' | 'unapproved' | 'off' | 'missing_dependency' | 'on';

/** Dependencies passed to a dock's route registrar when mounted by the host. */
export interface DockRouteDeps {
  readonly dataDb: Database;
  readonly getSession: (c: Context<StationEnv>) => TenantSession;
  readonly getState: (c: Context<StationEnv>) => DockState;
}

/** Pages anyone holding a printed code may open. They can only read. */
export interface PublicRoutes {
  get(path: string, handler: Handler<StationEnv>): void;
}

export interface PublicRouteDeps {
  readonly dataDb: Database;
  readonly getSession: (c: Context<StationEnv>) => TenantSession;
  /** The scanned place. Its id is the dock's own: check that the dock knows it. */
  readonly getPlace: (c: Context<StationEnv>) => OpenPlace;
}

export interface DinerRouteDeps extends DockRouteDeps {
  /** The phone asking. Show only what belongs to this visit or its place. */
  readonly getVisit: (c: Context<StationEnv>) => DinerVisit;
}

export interface DockDefinition {
  readonly manifest: DockManifest;
  /** For signed-in staff. Nobody else reaches these. */
  readonly registerRoutes: (app: Hono<StationEnv>, deps: DockRouteDeps) => void;
  /** At `/api/public/:code/docks/<id>`, kept by phones for a minute. */
  readonly registerPublicRoutes?: (app: PublicRoutes, deps: PublicRouteDeps) => void;
  /** At `/api/visits/:visitId/docks/<id>`, for a phone with an open visit. */
  readonly registerDinerRoutes?: (app: Hono<StationEnv>, deps: DinerRouteDeps) => void;
  readonly openItems: (ctx: DockContext) => Promise<DockOpenItems>;
}

/** Validates a dock manifest and returns a frozen dock definition. */
export function defineDock(definition: DockDefinition): DockDefinition {
  const manifest = dockManifestSchema.parse(definition.manifest);
  return Object.freeze({
    manifest: Object.freeze(manifest),
    registerRoutes: definition.registerRoutes,
    ...(definition.registerPublicRoutes !== undefined
      ? { registerPublicRoutes: definition.registerPublicRoutes }
      : {}),
    ...(definition.registerDinerRoutes !== undefined
      ? { registerDinerRoutes: definition.registerDinerRoutes }
      : {}),
    openItems: definition.openItems,
  });
}
