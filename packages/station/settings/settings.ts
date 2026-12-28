import { data, type TenantSession, type Tx } from '@flicker/db';
import { and, eq, sql } from 'drizzle-orm';
import { AppError } from '../src/errors';

type SettingType = 'boolean' | 'string' | 'number';
export type SettingValue = boolean | string | number;

/** The part of a dock's manifest that this needs. */
export interface SettingsManifest {
  readonly id: string;
  readonly name: string;
  readonly settings: Readonly<
    Record<
      string,
      { readonly label: string; readonly type: SettingType; readonly default: SettingValue }
    >
  >;
}

interface TypeOf {
  boolean: boolean;
  string: string;
  number: number;
}
/** Each setting with the type its manifest gives it. */
export type SettingsOf<M extends Pick<SettingsManifest, 'settings'>> = {
  readonly [K in keyof M['settings']]: TypeOf[M['settings'][K]['type']];
};

const MAX_TEXT = 1_000;
const s = data.dockSettings;

const fits = (value: unknown, type: SettingType): value is SettingValue =>
  typeof value === type &&
  (typeof value !== 'number' || Number.isFinite(value)) &&
  // Postgres cannot store the character U+0000.
  (typeof value !== 'string' || (value.length <= MAX_TEXT && !value.includes('\0')));

/** The default, unless something was chosen that still has the right type. */
export function withDefaults<const M extends Pick<SettingsManifest, 'settings'>>(
  manifest: M,
  chosen: Readonly<Record<string, unknown>>,
): SettingsOf<M> {
  return Object.fromEntries(
    Object.entries(manifest.settings).map(([key, setting]) => {
      const value = Object.hasOwn(chosen, key) ? chosen[key] : undefined;
      return [key, fits(value, setting.type) ? value : setting.default];
    }),
  ) as SettingsOf<M>;
}

/** For a dock: its settings in this restaurant. Read them in the transaction that uses them. */
export async function readSettings<const M extends SettingsManifest>(
  tx: Tx,
  session: TenantSession,
  manifest: M,
): Promise<SettingsOf<M>> {
  const [row] = await tx
    .select({ chosen: s.chosen })
    .from(s)
    .where(and(eq(s.tenantId, session.tenantId), eq(s.dockId, manifest.id)));
  return withDefaults(manifest, row?.chosen ?? {});
}

/** What was chosen, by dock id. */
export async function readAllChosen(
  tx: Tx,
  session: TenantSession,
): Promise<Map<string, Readonly<Record<string, unknown>>>> {
  const rows = await tx
    .select({ dockId: s.dockId, chosen: s.chosen })
    .from(s)
    .where(eq(s.tenantId, session.tenantId));
  return new Map(rows.map((row) => [row.dockId, row.chosen]));
}

export type SettingsChange = Readonly<Record<string, SettingValue | null>>;

/** Saves only the named settings, so two people changing different ones both keep their change. */
export async function changeSettings<const M extends SettingsManifest>(
  tx: Tx,
  session: TenantSession,
  manifest: M,
  change: SettingsChange,
): Promise<SettingsOf<M>> {
  const chosen: Record<string, SettingValue> = {};
  const backToDefault: string[] = [];
  for (const [key, value] of Object.entries(change)) {
    const setting = Object.hasOwn(manifest.settings, key) ? manifest.settings[key] : undefined;
    if (setting === undefined) throw new AppError('VALIDATION_FAILED');
    if (value === null) backToDefault.push(key);
    else if (fits(value, setting.type)) chosen[key] = value;
    else throw new AppError('VALIDATION_FAILED');
  }
  const [saved] = await tx
    .insert(s)
    .values({ tenantId: session.tenantId, dockId: manifest.id, chosen })
    .onConflictDoUpdate({
      target: [s.tenantId, s.dockId],
      set: {
        chosen: sql`(${s.chosen} || excluded.chosen) - ${sql.param(backToDefault)}::text[]`,
        updatedAt: sql`now()`,
      },
    })
    .returning({ chosen: s.chosen });
  return withDefaults(manifest, saved?.chosen ?? {});
}
