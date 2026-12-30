import type { TenantSession, Tx } from '@flicker/db';
import { and, eq, or } from 'drizzle-orm';
import { z } from 'zod';
import { PLAIN_LOOK, THEMES, type Look } from '../client/look';
import * as t from '../db/schema';

export const lookInput = z.strictObject({
  theme: z.enum(THEMES),
  showPhotos: z.boolean(),
  logoId: z.uuid().nullable(),
  coverId: z.uuid().nullable(),
  /** The version the screen was filled from. 0: never saved. */
  version: z.int().min(0),
});

export async function readLook(
  tx: Tx,
  { tenantId }: TenantSession,
): Promise<Look & { readonly version: number }> {
  const [row] = await tx
    .select()
    .from(t.look)
    .where(and(eq(t.look.tenantId, tenantId), eq(t.look.id, tenantId)));
  if (row === undefined) return { ...PLAIN_LOOK, version: 0 };
  const { theme, showPhotos, logoId, coverId, version } = row;
  return { theme, showPhotos, logoId, coverId, version };
}

/** The look as diners get it, without the version. */
export async function shownLook(tx: Tx, session: TenantSession): Promise<Look> {
  const { theme, showPhotos, logoId, coverId } = await readLook(tx, session);
  return { theme, showPhotos, logoId, coverId };
}

/** Whether the logo or cover photo is this one, so that it is not tidied away. */
export async function lookUses(
  tx: Tx,
  { tenantId }: TenantSession,
  photoId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: t.look.id })
    .from(t.look)
    .where(
      and(
        eq(t.look.tenantId, tenantId),
        or(eq(t.look.logoId, photoId), eq(t.look.coverId, photoId)),
      ),
    );
  return row !== undefined;
}
