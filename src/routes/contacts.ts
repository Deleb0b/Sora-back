import { and, asc, count, desc, eq, isNull, ne } from 'drizzle-orm';
import type { FastifyPluginCallback } from 'fastify';
import { LIMITS } from '../config.js';
import type { Db } from '../db/client.js';
import { contacts, type ContactRow } from '../db/schema.js';
import { HttpError, isUniqueViolation, notFound, parseInput } from '../lib/errors.js';
import { createId } from '../lib/ids.js';
import { newLinkToken, type TelegramBot } from '../notifications/telegramBot.js';
import { contactInputSchema, contactPatchSchema, type Contact } from '../schemas/contact.schema.js';

/**
 * Contactos de emergencia de la usuaria autenticada (requiere sesión).
 *   GET    /contacts                   lista (principal primero, luego por antigüedad)
 *   POST   /contacts                   crear (400, 409 teléfono repetido, 422 límite)
 *   PATCH  /contacts/:id               editar o marcar como principal
 *   DELETE /contacts/:id               eliminar (si era la principal, la siguiente hereda)
 *   POST   /contacts/:id/telegram/link nuevo enlace de vinculación (el anterior deja de servir)
 *   DELETE /contacts/:id/telegram      desvincular su Telegram (deja de recibir alertas)
 *
 * Telegram: cada contacto tiene un enlace t.me/<bot>?start=<token>. La usuaria se lo comparte; el
 * contacto lo abre y pulsa «Iniciar». Solo los contactos vinculados reciben las alertas.
 *
 * Toda consulta filtra por `userId`: el contacto de otra usuaria responde 404, igual que uno inexistente.
 */

const PHONE_TAKEN = () =>
  new HttpError(409, 'Este número ya está en tu red.', { phone: 'Ya tienes un contacto con este número.' });
const CONTACT_GONE = () => notFound('Este contacto ya no existe.');

type IdParams = { id: string };

export const contactsRoutes: FastifyPluginCallback<{ db: Db; bot: TelegramBot | null }> = (app, { db, bot }, done) => {
  const mine = (userId: string) => eq(contacts.userId, userId);
  const byId = (userId: string, id: string) => and(mine(userId), eq(contacts.id, id));

  /** Respuesta pública: nunca expone el chat de Telegram ni el token suelto, solo el enlace. */
  const toContact = (row: ContactRow): Contact => ({
    id: row.id,
    name: row.name,
    phone: row.phone,
    relation: row.relation,
    isPrimary: row.isPrimary,
    available: row.available,
    createdAt: row.createdAt,
    telegram: {
      linked: row.telegramChatId !== null,
      linkedAt: row.telegramLinkedAt,
      link: row.telegramChatId === null && row.telegramLinkToken && bot ? bot.linkFor(row.telegramLinkToken) : null,
    },
  });

  const phoneTaken = (userId: string, phone: string, exceptId?: string) =>
    !!db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(mine(userId), eq(contacts.phone, phone), exceptId ? ne(contacts.id, exceptId) : undefined))
      .get();

  const conflict = (error: unknown) => (isUniqueViolation(error) ? PHONE_TAKEN() : error);

  app.get('/contacts', async (req): Promise<Contact[]> => {
    // Contactos sin vincular y sin token (p. ej. creados antes de Telegram): se les da uno.
    for (const { id } of db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(mine(req.userId), isNull(contacts.telegramChatId), isNull(contacts.telegramLinkToken)))
      .all()) {
      db.update(contacts).set({ telegramLinkToken: newLinkToken() }).where(eq(contacts.id, id)).run();
    }
    return db
      .select()
      .from(contacts)
      .where(mine(req.userId))
      .orderBy(desc(contacts.isPrimary), asc(contacts.createdAt))
      .all()
      .map(toContact);
  });

  app.post('/contacts', async (req, reply): Promise<Contact> => {
    const { userId } = req;
    const input = parseInput(contactInputSchema, req.body);
    try {
      const contact = db.transaction((tx) => {
        const total = tx.select({ n: count() }).from(contacts).where(mine(userId)).get()?.n ?? 0;
        if (total >= LIMITS.maxContacts) {
          throw new HttpError(422, `Solo puedes tener ${LIMITS.maxContacts} contactos de emergencia.`);
        }
        if (input.phone && phoneTaken(userId, input.phone)) throw PHONE_TAKEN();
        return tx
          .insert(contacts)
          .values({
            ...input,
            id: createId('c'),
            userId,
            isPrimary: total === 0,
            available: true,
            createdAt: new Date().toISOString(),
            telegramLinkToken: newLinkToken(),
          })
          .returning()
          .get();
      });
      return reply.code(201).send(toContact(contact));
    } catch (error) {
      throw conflict(error);
    }
  });

  app.patch<{ Params: IdParams }>('/contacts/:id', async (req): Promise<Contact> => {
    const { userId } = req;
    const { id } = req.params;
    const patch = parseInput(contactPatchSchema, req.body);
    try {
      const updated = db.transaction((tx) => {
        const current = tx.select().from(contacts).where(byId(userId, id)).get();
        if (!current) throw CONTACT_GONE();
        if (patch.phone && phoneTaken(userId, patch.phone, id)) throw PHONE_TAKEN();
        if (Object.keys(patch).length === 0) return current;
        // Solo puede haber una principal por usuaria.
        if (patch.isPrimary) {
          tx.update(contacts).set({ isPrimary: false }).where(and(mine(userId), ne(contacts.id, id))).run();
        }
        return tx.update(contacts).set(patch).where(byId(userId, id)).returning().get()!;
      });
      return toContact(updated);
    } catch (error) {
      throw conflict(error);
    }
  });

  app.post<{ Params: IdParams }>('/contacts/:id/telegram/link', async (req): Promise<Contact> => {
    const current = db.select().from(contacts).where(byId(req.userId, req.params.id)).get();
    if (!current) throw CONTACT_GONE();
    if (current.telegramChatId) throw new HttpError(409, 'Este contacto ya está vinculado a Telegram.');
    const updated = db
      .update(contacts)
      .set({ telegramLinkToken: newLinkToken() })
      .where(eq(contacts.id, current.id))
      .returning()
      .get()!;
    return toContact(updated);
  });

  app.delete<{ Params: IdParams }>('/contacts/:id/telegram', async (req): Promise<Contact> => {
    const current = db.select().from(contacts).where(byId(req.userId, req.params.id)).get();
    if (!current) throw CONTACT_GONE();
    const updated = db
      .update(contacts)
      .set({ telegramChatId: null, telegramLinkedAt: null, telegramLinkToken: newLinkToken() })
      .where(eq(contacts.id, current.id))
      .returning()
      .get()!;
    return toContact(updated);
  });

  app.delete<{ Params: IdParams }>('/contacts/:id', async (req, reply) => {
    const { userId } = req;
    db.transaction((tx) => {
      const removed = tx.delete(contacts).where(byId(userId, req.params.id)).returning().get();
      if (!removed) throw CONTACT_GONE();
      if (removed.isPrimary) {
        const next = tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(mine(userId))
          .orderBy(asc(contacts.createdAt))
          .limit(1)
          .get();
        if (next) tx.update(contacts).set({ isPrimary: true }).where(eq(contacts.id, next.id)).run();
      }
    });
    return reply.code(204).send();
  });

  done();
};
