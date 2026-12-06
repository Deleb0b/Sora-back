import { eq } from 'drizzle-orm';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { DEFAULT_SETTINGS } from '../db/defaults.js';
import { settings } from '../db/schema.js';
import { parseInput } from '../lib/errors.js';
import { settingsSchema, type Settings } from '../schemas/settings.schema.js';

/**
 * Ajustes de la alerta de la usuaria autenticada (requiere sesión).
 *   GET /settings   ajustes actuales (los valores por defecto si aún no se han guardado)
 *   PUT /settings   reemplazar los ajustes
 */
export const settingsRoutes: FastifyPluginCallback<{ db: Db }> = (app, { db }, done) => {
  app.get('/settings', async (req): Promise<Settings> => {
    const [row] = await db.select().from(settings).where(eq(settings.userId, req.userId)).limit(1);
    if (!row) return DEFAULT_SETTINGS;
    const { userId: _userId, ...data } = row;
    return data;
  });

  app.put('/settings', async (req): Promise<Settings> => {
    const data = parseInput(settingsSchema, req.body);
    await db
      .insert(settings)
      .values({ userId: req.userId, ...data })
      .onConflictDoUpdate({ target: settings.userId, set: data });
    return data;
  });

  done();
};
