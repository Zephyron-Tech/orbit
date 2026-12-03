import { Hono } from 'hono';
import { z } from 'zod';

import { prisma } from '@orbit-api/lib/db/prisma';
import { acceptSuggestion, dismissSuggestion, listPendingSuggestions } from '@orbit-api/lib/finance/recurring-suggestions-service';
import type { AuthEnv } from '@orbit-api/middleware/auth';
import { requireAuth } from '@orbit-api/middleware/auth';

const acceptSchema = z.object({
  name: z.string().trim().min(1, 'Zadejte název').max(80),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/, 'Neplatná částka').refine((value) => Number(value) > 0, 'Částka musí být kladná'),
  dueDay: z.number().int().min(1).max(31),
  categoryId: z.uuid().nullable().default(null),
});

export const recurringSuggestions = new Hono<AuthEnv>()
  .use('*', requireAuth)
  .get('/', async (c) => {
    const [suggestions, categories] = await Promise.all([
      listPendingSuggestions(),
      prisma.category.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    ]);
    return c.json({ suggestions, categories });
  })
  .post('/:id/accept', async (c) => {
    const id = z.uuid().safeParse(c.req.param('id'));
    if (!id.success) return c.json({ error: 'Neplatné id' }, 400);
    const body = acceptSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Neplatná data' }, 400);
    const result = await acceptSuggestion(id.data, body.data);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true });
  })
  .post('/:id/dismiss', async (c) => {
    const id = z.uuid().safeParse(c.req.param('id'));
    if (!id.success) return c.json({ error: 'Neplatné id' }, 400);
    const result = await dismissSuggestion(id.data);
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ ok: true });
  });
