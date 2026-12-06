import { and, count, desc, eq, inArray, isNotNull, lt, or } from 'drizzle-orm';
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { LIMITS } from '../config.js';
import type { Db, Queryable } from '../db/client.js';
import { alertDeliveries, alerts, contacts, users, type AlertRow } from '../db/schema.js';
import { HttpError, notFound, parseInput } from '../lib/errors.js';
import { createId } from '../lib/ids.js';
import type { AlertNotifier, DeliveryChannel } from '../notifications/alertNotifier.js';
import { alertTelegram, safeTelegram, type SenderInfo } from '../notifications/telegramMessages.js';
import { alertMessage, safeMessage } from '../notifications/messages.js';
import { sendAlertInputSchema, type AlertPage, type DeliverySummary, type SosAlert } from '../schemas/alert.schema.js';

/**
 * Alertas SOS de la usuaria autenticada (requiere sesión).
 *   GET  /alerts?cursor&limit     historial, más recientes primero, paginado por cursor
 *   POST /alerts                  enviar una alerta (y avisar a la red por Telegram)
 *   POST /alerts/:id/resolve      «Estoy a salvo»: marca la alerta como resuelta y avisa a la red
 *
 * El cursor es opaco para el front: codifica (createdAt, id) del último elemento de la página,
 * así la paginación no se descuadra si llegan alertas nuevas mientras se navega.
 *
 * Los avisos se envían DESPUÉS de responder (AlertNotifier): el botón SOS no espera a Telegram. Por eso la respuesta de POST /alerts trae `notifications.pendientes`; el historial
 * muestra el resultado.
 */

const historyQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(LIMITS.historyMaxPageSize).default(LIMITS.historyPageSize),
});

const cursorSchema = z.tuple([z.iso.datetime(), z.string().min(1)]);

const encodeCursor = (row: Pick<AlertRow, 'createdAt' | 'id'>) =>
  Buffer.from(JSON.stringify([row.createdAt, row.id])).toString('base64url');

function decodeCursor(cursor: string) {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    throw new HttpError(400, 'El cursor de paginación no es válido.');
  }
}

export const toAlert = (
  { lat, lng, userId: _userId, ...row }: AlertRow,
  notifications: DeliverySummary | null = null,
): SosAlert => ({
  ...row,
  location: lat !== null && lng !== null ? { lat, lng } : null,
  notifications,
});

type IdParams = { id: string };

export const alertsRoutes: FastifyPluginCallback<{ db: Db; notifier: AlertNotifier }> = (app, { db, notifier }, done) => {
  /** Resumen de los avisos de cada alerta (solo los del aviso inicial, no los de «a salvo»). */
  async function summaries(alertIds: string[]): Promise<Map<string, DeliverySummary>> {
    const result = new Map<string, DeliverySummary>();
    if (alertIds.length === 0) return result;
    const rows = await db
      .select({ alertId: alertDeliveries.alertId, status: alertDeliveries.status, n: count() })
      .from(alertDeliveries)
      .where(and(inArray(alertDeliveries.alertId, alertIds), eq(alertDeliveries.kind, 'alerta')))
      .groupBy(alertDeliveries.alertId, alertDeliveries.status);
    for (const { alertId, status, n } of rows) {
      const s = result.get(alertId) ?? { enviados: 0, fallidos: 0, pendientes: 0 };
      if (status === 'enviado') s.enviados += n;
      else if (status === 'fallido') s.fallidos += n;
      else s.pendientes += n;
      result.set(alertId, s);
    }
    return result;
  }

  const summaryOf = async (alertId: string) => (await summaries([alertId])).get(alertId) ?? null;

  const senderInfo = async (userId: string): Promise<SenderInfo> => {
    const [user] = await db.select({ name: users.name, phone: users.phone }).from(users).where(eq(users.id, userId)).limit(1);
    if (!user) throw new HttpError(401, 'Tu sesión terminó. Vuelve a entrar.');
    return user;
  };

  /** Contactos que reciben avisos: los vinculados a Telegram (el teléfono está «en proceso»). */
  const reachableCount = async (q: Queryable, userId: string) => {
    const [row] = await q
      .select({ n: count() })
      .from(contacts)
      .where(and(eq(contacts.userId, userId), isNotNull(contacts.telegramChatId)));
    return row?.n ?? 0;
  };

  /** Crea un aviso `pendiente` por contacto y canal activo (Telegram → su chat; WhatsApp → teléfono). */
  async function queueDeliveries(q: Queryable, userId: string, alertId: string, kind: 'alerta' | 'a_salvo', now: string) {
    const channels = notifier.channels;
    if (channels.length === 0) return 0;
    const network = await q.select().from(contacts).where(eq(contacts.userId, userId));
    const rows = network.flatMap((c) => {
      const address: Record<DeliveryChannel, string | null> = { telegram: c.telegramChatId, whatsapp: c.phone };
      return channels
        .filter((channel) => address[channel])
        .map((channel) => ({
          id: createId('aviso'),
          alertId,
          contactId: c.id,
          contactName: c.name,
          channel,
          address: address[channel]!,
          kind,
          status: 'pendiente' as const,
          createdAt: now,
          updatedAt: now,
        }));
    });
    if (rows.length > 0) await q.insert(alertDeliveries).values(rows);
    return rows.length;
  }

  app.get('/alerts', async (req): Promise<AlertPage> => {
    const { cursor, limit } = parseInput(historyQuerySchema, req.query);
    const after = cursor ? decodeCursor(cursor) : null;
    const mine = eq(alerts.userId, req.userId);

    const rows = await db
      .select()
      .from(alerts)
      .where(
        and(
          mine,
          after
            ? or(lt(alerts.createdAt, after[0]), and(eq(alerts.createdAt, after[0]), lt(alerts.id, after[1])))
            : undefined,
        ),
      )
      .orderBy(desc(alerts.createdAt), desc(alerts.id))
      .limit(limit + 1); // uno de más para saber si hay otra página

    const items = rows.slice(0, limit);
    const last = items.at(-1);
    const [{ n: total } = { n: 0 }] = await db.select({ n: count() }).from(alerts).where(mine);
    const byAlert = await summaries(items.map((a) => a.id));

    return {
      items: items.map((a) => toAlert(a, byAlert.get(a.id) ?? null)),
      nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
      total,
    };
  });

  app.post('/alerts', async (req, reply): Promise<SosAlert> => {
    const input = parseInput(sendAlertInputSchema, req.body);
    const { userId } = req;
    const now = new Date().toISOString();

    const { row, queued } = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(alerts)
        .values({
          id: createId('alerta'),
          userId,
          createdAt: now,
          status: 'enviada',
          message: input.message,
          lat: input.location?.lat ?? null,
          lng: input.location?.lng ?? null,
          contactsNotified: await reachableCount(tx, userId),
        })
        .returning();
      return { row: row!, queued: await queueDeliveries(tx, userId, row!.id, 'alerta', now) };
    });

    if (queued > 0) {
      const sender = await senderInfo(userId);
      notifier.notify(row.id, 'alerta', (delivery) => ({
        telegram: alertTelegram({ sender, contactName: delivery.contactName, message: input.message, location: input.location, createdAt: now }),
        whatsapp: alertMessage({ sender, message: input.message, location: input.location, createdAt: now }),
      }));
    }
    const notifications = queued > 0 ? { enviados: 0, fallidos: 0, pendientes: queued } : null;
    return reply.code(201).send(toAlert(row, notifications));
  });

  app.post<{ Params: IdParams }>('/alerts/:id/resolve', async (req): Promise<SosAlert> => {
    const { userId } = req;
    const now = new Date().toISOString();

    // Solo pasa de `enviada` a `resuelta` una vez (UPDATE … WHERE status = 'enviada'): si llegan dos
    // peticiones a la vez (doble toque o reintento sin conexión), solo una avisa a la red.
    const result = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(alerts)
        .set({ status: 'resuelta' })
        .where(and(eq(alerts.userId, userId), eq(alerts.id, req.params.id), eq(alerts.status, 'enviada')))
        .returning();
      if (!row) return null;
      return { row, queued: await queueDeliveries(tx, userId, row.id, 'a_salvo', now) };
    });

    if (!result) {
      // Ya estaba resuelta (o cancelada): idempotente, no reenvía nada. O no existe / es de otra cuenta.
      const [current] = await db
        .select()
        .from(alerts)
        .where(and(eq(alerts.userId, userId), eq(alerts.id, req.params.id)))
        .limit(1);
      if (!current) throw notFound('Esta alerta ya no existe.');
      return toAlert(current, await summaryOf(current.id));
    }

    const { row, queued } = result;
    if (queued > 0) {
      const sender = await senderInfo(userId);
      notifier.notify(row.id, 'a_salvo', (delivery) => ({
        telegram: safeTelegram({ sender, contactName: delivery.contactName, resolvedAt: now }),
        whatsapp: safeMessage({ sender, resolvedAt: now }),
      }));
    }
    return toAlert(row, await summaryOf(row.id));
  });

  done();
};
