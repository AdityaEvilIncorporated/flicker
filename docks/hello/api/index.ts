import { defineDock } from '@flicker/dock-sdk';
import { displayName, recordId } from '@flicker/schemas';
import { AppError, insertIdempotent, readJson } from '@flicker/station';
import { and, desc, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import { dkHelloNotes } from '../db/schema';
import { helloManifest } from '../manifest';

const NOTES_LIMIT = 200;

const noteInput = z.strictObject({
  id: recordId,
  title: displayName,
});

export const helloDock = defineDock({
  manifest: helloManifest,
  registerRoutes(app, deps) {
    app.get('/notes', async (c) => {
      const session = deps.getSession(c);
      const notes = await deps.dataDb.withTenant(session, (tx) =>
        tx
          .select({
            id: dkHelloNotes.id,
            title: dkHelloNotes.title,
            status: dkHelloNotes.status,
            createdAt: dkHelloNotes.createdAt,
            updatedAt: dkHelloNotes.updatedAt,
          })
          .from(dkHelloNotes)
          .orderBy(desc(dkHelloNotes.createdAt))
          .limit(NOTES_LIMIT),
      );
      return c.json({ notes });
    });

    app.post('/notes', async (c) => {
      const session = deps.getSession(c);
      const input = await readJson(c, noteInput);
      const { record, replay } = await deps.dataDb.withTenant(session, (tx) =>
        insertIdempotent({
          insert: () =>
            tx
              .insert(dkHelloNotes)
              .values({
                tenantId: session.tenantId,
                id: input.id,
                title: input.title,
              })
              .onConflictDoNothing()
              .returning({
                id: dkHelloNotes.id,
                title: dkHelloNotes.title,
                status: dkHelloNotes.status,
              }),
          find: async () => {
            const rows = await tx
              .select({
                id: dkHelloNotes.id,
                title: dkHelloNotes.title,
                status: dkHelloNotes.status,
              })
              .from(dkHelloNotes)
              .where(
                and(eq(dkHelloNotes.tenantId, session.tenantId), eq(dkHelloNotes.id, input.id)),
              );
            return rows[0];
          },
        }),
      );
      if (replay) c.header('X-Idempotent-Replay', 'true');
      return c.json({ note: record }, replay ? 200 : 201);
    });

    app.patch('/notes/:id/close', async (c) => {
      const session = deps.getSession(c);
      const parsedId = recordId.safeParse(c.req.param('id'));
      if (!parsedId.success) throw new AppError('INVALID_RECORD_ID');
      const note = await deps.dataDb.withTenant(session, async (tx) => {
        const [updated] = await tx
          .update(dkHelloNotes)
          .set({ status: 'closed', updatedAt: new Date() })
          .where(
            and(
              eq(dkHelloNotes.tenantId, session.tenantId),
              eq(dkHelloNotes.id, parsedId.data),
              ne(dkHelloNotes.status, 'closed'),
            ),
          )
          .returning({
            id: dkHelloNotes.id,
            title: dkHelloNotes.title,
            status: dkHelloNotes.status,
          });
        if (updated !== undefined) return updated;

        const [existing] = await tx
          .select({
            id: dkHelloNotes.id,
            title: dkHelloNotes.title,
            status: dkHelloNotes.status,
          })
          .from(dkHelloNotes)
          .where(
            and(eq(dkHelloNotes.tenantId, session.tenantId), eq(dkHelloNotes.id, parsedId.data)),
          );
        return existing;
      });
      if (note === undefined) throw new AppError('NOT_FOUND');
      return c.json({ note });
    });
  },
  async openItems(ctx) {
    const rows = await ctx.dataDb.withTenant(ctx.session, (tx) =>
      tx
        .select({ id: dkHelloNotes.id, title: dkHelloNotes.title })
        .from(dkHelloNotes)
        .where(
          and(eq(dkHelloNotes.tenantId, ctx.session.tenantId), eq(dkHelloNotes.status, 'open')),
        )
        .orderBy(desc(dkHelloNotes.createdAt))
        .limit(NOTES_LIMIT),
    );
    return rows.map((row) => ({ kind: 'note', id: row.id, label: row.title }));
  },
});
