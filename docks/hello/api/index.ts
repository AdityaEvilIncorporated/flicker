import type { Database, TenantSession } from '@flicker/db';
import { asRead, defineDock, pageInput, toPage, type PageInput } from '@flicker/dock-sdk';
import { displayName, recordId } from '@flicker/schemas';
import { AppError, insertIdempotent, readJson } from '@flicker/station';
import { and, count, desc, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { dkHelloNotes } from '../db/schema';
import { helloManifest } from '../manifest';

/** Turning the dock off lists this many open notes and counts the rest. */
const OPEN_NOTES_LISTED = 50;

const noteInput = z.strictObject({
  id: recordId,
  title: displayName,
});

const searchInput = pageInput.extend({ text: displayName });

/** Newest first. `total` counts every match, not only this page. */
async function listNotes(
  dataDb: Database,
  session: TenantSession,
  { after, limit, text }: PageInput & { text?: string },
) {
  return dataDb.withTenant(session, async (tx) => {
    const matches = and(
      eq(dkHelloNotes.tenantId, session.tenantId),
      text === undefined
        ? undefined
        : sql`strpos(lower(${dkHelloNotes.title}), lower(${text})) > 0`,
    );
    let older;
    if (after !== undefined) {
      // As text, because a JavaScript date drops the microseconds and would skip or repeat notes.
      const [last] = await tx
        .select({ createdAt: sql<string>`${dkHelloNotes.createdAt}::text` })
        .from(dkHelloNotes)
        .where(and(eq(dkHelloNotes.tenantId, session.tenantId), eq(dkHelloNotes.id, after)));
      if (last === undefined) throw new AppError('NOT_FOUND');
      older = sql`(${dkHelloNotes.createdAt}, ${dkHelloNotes.id}) < (${last.createdAt}::timestamptz, ${after}::uuid)`;
    }
    const found = await tx
      .select({
        id: dkHelloNotes.id,
        title: dkHelloNotes.title,
        status: dkHelloNotes.status,
        createdAt: dkHelloNotes.createdAt,
        updatedAt: dkHelloNotes.updatedAt,
      })
      .from(dkHelloNotes)
      .where(and(matches, older))
      .orderBy(desc(dkHelloNotes.createdAt), desc(dkHelloNotes.id))
      .limit(limit + 1);
    const [counted] = await tx.select({ total: count() }).from(dkHelloNotes).where(matches);
    const { rows, next } = toPage(found, limit);
    return { notes: rows, total: counted?.total ?? 0, next };
  });
}

export const helloDock = defineDock({
  manifest: helloManifest,
  registerRoutes(app, deps) {
    app.get('/notes', async (c) => {
      const page = pageInput.parse(c.req.query());
      return c.json(await listNotes(deps.dataDb, deps.getSession(c), page));
    });

    // What people search for stays out of the address and so out of logs (L-151).
    app.post(
      '/notes/search',
      asRead(async (c) => {
        const search = await readJson(c, searchInput);
        return c.json(await listNotes(deps.dataDb, deps.getSession(c), search));
      }),
    );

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
    const open = and(
      eq(dkHelloNotes.tenantId, ctx.session.tenantId),
      eq(dkHelloNotes.status, 'open'),
    );
    return ctx.dataDb.withTenant(ctx.session, async (tx) => {
      const rows = await tx
        .select({ id: dkHelloNotes.id, title: dkHelloNotes.title })
        .from(dkHelloNotes)
        .where(open)
        .orderBy(desc(dkHelloNotes.createdAt), desc(dkHelloNotes.id))
        .limit(OPEN_NOTES_LISTED);
      const [counted] = await tx.select({ total: count() }).from(dkHelloNotes).where(open);
      return {
        items: rows.map((row) => ({ kind: 'note', id: row.id, label: row.title })),
        total: counted?.total ?? 0,
      };
    });
  },
});
