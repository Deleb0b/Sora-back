import { and, asc, count, desc, eq, ne } from 'drizzle-orm';
import type { FastifyPluginCallback } from 'fastify';
import { config, LIMITS } from '../config.js';
import type { Db } from '../db/client.js';
import { contacts, users, type ContactRow } from '../db/schema.js';
import { HttpError, isUniqueViolation, notFound, parseInput } from '../lib/errors.js';
import { createId } from '../lib/ids.js';
import type { AlertNotifier } from '../notifications/alertNotifier.js';
import { invitationEmail, LOGO_ATTACHMENT } from '../notifications/emailTemplates.js';
import { contactInputSchema, contactPatchSchema, type Contact } from '../schemas/contact.schema.js';

/**
 * Contactos de emergencia de la usuaria autenticada (requiere sesión).
 *   GET    /contacts         lista (principal primero, luego por antigüedad)
 *   POST   /contacts         crear (400, 409 correo o teléfono repetido, 422 límite)
 *   PATCH  /contacts/:id     editar o marcar como principal
 *   DELETE /contacts/:id     eliminar (si era la principal, la siguiente hereda)
 *   POST   /contacts/:id/invite   reenviar el correo de bienvenida (espera 5 min entre envíos)
 *
 * Invitación: al crear un contacto o cambiarle el correo se le envía «X te agregó a su red de
 * confianza». Así conoce a Sora antes de una emergencia y puede sacar el remitente de Spam. Aquí sí
 * se espera al servidor de correo (con límite de tiempo) para devolver `invitedAt`; si falla, el
 * contacto se guarda igual y se puede reenviar después.
 *
 * Toda consulta filtra por `userId`: el contacto de otra usuaria responde 404, igual que uno inexistente.
 */

const PHONE_TAKEN = () =>
  new HttpError(409, 'Este número ya está en tu red.', { phone: 'Ya tienes un contacto con este número.' });
const EMAIL_TAKEN = () =>
  new HttpError(409, 'Este correo ya está en tu red.', { email: 'Ya tienes un contacto con este correo.' });
const CONTACT_GONE = () => notFound('Este contacto ya no existe.');

/** Tiempo mínimo entre dos invitaciones al mismo contacto (evita usar Sora para molestar a alguien). */
export const INVITE_COOLDOWN_MS = 5 * 60_000;

type IdParams = { id: string };

const toContact = ({ userId: _userId, ...contact }: typeof contacts.$inferSelect): Contact => contact;

export const contactsRoutes: FastifyPluginCallback<{ db: Db; notifier: AlertNotifier }> = (app, { db, notifier }, done) => {
  const mine = (userId: string) => eq(contacts.userId, userId);
  const byId = (userId: string, id: string) => and(mine(userId), eq(contacts.id, id));

  const phoneTaken = (userId: string, phone: string, exceptId?: string) =>
    !!db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(mine(userId), eq(contacts.phone, phone), exceptId ? ne(contacts.id, exceptId) : undefined))
      .get();

  const emailTaken = (userId: string, email: string, exceptId?: string) =>
    !!db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(mine(userId), eq(contacts.email, email), exceptId ? ne(contacts.id, exceptId) : undefined))
      .get();

  /** Un choque con el índice único (carrera entre dos peticiones): ¿fue el correo o el teléfono? */
  const conflict = (error: unknown) =>
    isUniqueViolation(error) ? (String((error as Error).message).includes('email') ? EMAIL_TAKEN() : PHONE_TAKEN()) : error;

  const canInvite = () => notifier.channels.includes('email');

  /**
   * Última invitación por cuenta + correo. Independiente del contacto: así no se puede saltar la espera
   * borrando y volviendo a crear el contacto para llenarle el correo a alguien. En memoria: si el
   * servidor se reinicia se pierde, lo cual es aceptable para este límite.
   */
  const lastInvite = new Map<string, number>();
  const inviteKey = (userId: string, email: string) => `${userId}:${email}`;
  const inCooldown = (userId: string, email: string) => {
    const last = lastInvite.get(inviteKey(userId, email));
    return last !== undefined && Date.now() - last < INVITE_COOLDOWN_MS;
  };

  /** Envía la invitación y, si llegó, guarda `invitedAt`. Nunca lanza: devuelve el contacto actualizado y el error. */
  async function invite(
    userId: string,
    contact: ContactRow,
  ): Promise<{ contact: ContactRow; error: string | null; cooldown?: boolean }> {
    if (!contact.email || !canInvite()) return { contact, error: 'El envío de correos no está configurado.' };
    if (inCooldown(userId, contact.email)) return { contact, error: 'Invitación enviada hace poco.', cooldown: true };
    const sender = db.select({ name: users.name, email: users.email, phone: users.phone }).from(users).where(eq(users.id, userId)).get();
    if (!sender) return { contact, error: 'Cuenta no encontrada.' };

    const result = await notifier.sendEmailNow({
      ...invitationEmail({ sender, contactName: contact.name, fromAddress: config.smtp?.user ?? null }),
      to: contact.email,
      attachments: [LOGO_ATTACHMENT],
    });
    if (!result.ok) return { contact, error: result.error };
    lastInvite.set(inviteKey(userId, contact.email), Date.now());

    const updated = db
      .update(contacts)
      .set({ invitedAt: new Date().toISOString() })
      .where(byId(userId, contact.id))
      .returning()
      .get();
    return { contact: updated ?? contact, error: null };
  }

  app.get('/contacts', async (req): Promise<Contact[]> =>
    db
      .select()
      .from(contacts)
      .where(mine(req.userId))
      .orderBy(desc(contacts.isPrimary), asc(contacts.createdAt))
      .all()
      .map(toContact),
  );

  app.post('/contacts', async (req, reply): Promise<Contact> => {
    const { userId } = req;
    const input = parseInput(contactInputSchema, req.body);
    try {
      const contact = db.transaction((tx) => {
        const total = tx.select({ n: count() }).from(contacts).where(mine(userId)).get()?.n ?? 0;
        if (total >= LIMITS.maxContacts) {
          throw new HttpError(422, `Solo puedes tener ${LIMITS.maxContacts} contactos de emergencia.`);
        }
        if (emailTaken(userId, input.email)) throw EMAIL_TAKEN();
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
          })
          .returning()
          .get();
      });
      // El contacto ya está guardado: la invitación no puede hacer fallar la creación.
      const invited = canInvite() ? (await invite(userId, contact)).contact : contact;
      return reply.code(201).send(toContact(invited));
    } catch (error) {
      throw conflict(error);
    }
  });

  app.patch<{ Params: IdParams }>('/contacts/:id', async (req): Promise<Contact> => {
    const { userId } = req;
    const { id } = req.params;
    const patch = parseInput(contactPatchSchema, req.body);
    try {
      let emailChanged = false;
      const updated = db.transaction((tx) => {
        const current = tx.select().from(contacts).where(byId(userId, id)).get();
        if (!current) throw CONTACT_GONE();
        if (patch.email && emailTaken(userId, patch.email, id)) throw EMAIL_TAKEN();
        if (patch.phone && phoneTaken(userId, patch.phone, id)) throw PHONE_TAKEN();
        if (Object.keys(patch).length === 0) return current;
        emailChanged = patch.email !== undefined && patch.email !== current.email;
        // Solo puede haber una principal por usuaria.
        if (patch.isPrimary) {
          tx.update(contacts).set({ isPrimary: false }).where(and(mine(userId), ne(contacts.id, id))).run();
        }
        // Correo nuevo → invitación nueva (la anterior fue a otra dirección).
        const set = emailChanged ? { ...patch, invitedAt: null } : patch;
        return tx.update(contacts).set(set).where(byId(userId, id)).returning().get()!;
      });
      if (emailChanged && canInvite()) return toContact((await invite(userId, updated)).contact);
      return toContact(updated);
    } catch (error) {
      throw conflict(error);
    }
  });

  app.post<{ Params: IdParams }>('/contacts/:id/invite', async (req): Promise<Contact> => {
    const { userId } = req;
    const current = db.select().from(contacts).where(byId(userId, req.params.id)).get();
    if (!current) throw CONTACT_GONE();
    if (!current.email) throw new HttpError(400, 'Este contacto no tiene correo. Agrégaselo para invitarle.');
    if (!canInvite()) throw new HttpError(503, 'El envío de correos no está disponible en este momento.');
    if (current.invitedAt && Date.now() - new Date(current.invitedAt).getTime() < INVITE_COOLDOWN_MS) {
      throw new HttpError(429, 'Acabamos de enviarle la invitación. Espera unos minutos para reenviarla.');
    }
    const { contact, error, cooldown } = await invite(userId, current);
    if (cooldown) throw new HttpError(429, 'Acabamos de enviarle la invitación. Espera unos minutos para reenviarla.');
    if (error) throw new HttpError(502, 'No pudimos enviar la invitación. Inténtalo de nuevo más tarde.');
    return toContact(contact);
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
