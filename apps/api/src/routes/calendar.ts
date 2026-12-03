import { Hono } from 'hono';

import { loadCalendarMonth } from '@orbit-api/lib/finance/calendar-service';
import type { AuthEnv } from '@orbit-api/middleware/auth';
import { requireAuth } from '@orbit-api/middleware/auth';

export const calendar = new Hono<AuthEnv>().use('*', requireAuth).get('/', async (c) => {
  const result = await loadCalendarMonth(c.req.query('month'));
  if (!result) return c.json({ error: 'Neplatný měsíc' }, 400);
  return c.json(result);
});
