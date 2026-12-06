import { eq } from 'drizzle-orm';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Db } from '../db/client.js';
import { DEFAULT_SETTINGS } from '../db/defaults.js';
import { passwordResets, settings, users, type UserRow } from '../db/schema.js';
import { HttpError, isUniqueViolation, parseInput } from '../lib/errors.js';
import { createId } from '../lib/ids.js';
import { getDummyHash, hashPassword, verifyPassword } from '../lib/password.js';
import { consumePasswordReset, createPasswordReset, RESET_TTL_MINUTES } from '../lib/passwordResets.js';
import { createSession, deleteAllSessions, deleteSession, readBearerToken, resolveSession } from '../lib/sessions.js';
import { maskEmail, type Mailer } from '../notifications/email.js';
import { passwordResetEmail } from '../notifications/emailMessages.js';
import {
  forgotPasswordInputSchema,
  loginInputSchema,
  registerInputSchema,
  resetPasswordInputSchema,
  updateAccountInputSchema,
  type AuthResponse,
  type User,
} from '../schemas/auth.schema.js';

/**
 * Cuentas y sesión.
 *   POST /auth/register          crear cuenta → 201 { user, token }   (409 correo en uso)
 *   POST /auth/login             entrar → { user, token }             (401 datos incorrectos)
 *   POST /auth/logout            cerrar esta sesión → 204
 *   POST /auth/password/forgot   mandar el enlace para cambiar la contraseña → 204 (exista o no la cuenta)
 *   POST /auth/password/reset    nueva contraseña con el enlace → { user, token } (400 enlace inválido)
 *   GET  /auth/me                cuenta de la sesión actual
 *   PATCH /auth/me               cambiar nombre y/o correo (el correo exige la contraseña actual)
 *
 * El resto de la API exige `Authorization: Bearer <token>` (ver `requireAuth`).
 */

declare module 'fastify' {
  interface FastifyRequest {
    /** Id de la usuaria autenticada. Solo es válido dentro de rutas protegidas con `requireAuth`. */
    userId: string;
  }
}

const UNAUTHORIZED = () => new HttpError(401, 'Tu sesión terminó. Vuelve a entrar.');
const BAD_CREDENTIALS = () => new HttpError(401, 'El correo o la contraseña no son correctos.');
const EMAIL_TAKEN = () =>
  new HttpError(409, 'Ya existe una cuenta con este correo.', { email: 'Ya existe una cuenta con este correo. Prueba a entrar.' });
// 400 y no 401: el front interpreta 401 como «sesión caducada».
const RESET_LINK_INVALID = () =>
  new HttpError(400, 'Este enlace ya no sirve: caducó o ya se usó. Pide uno nuevo para cambiar tu contraseña.');

const toUser = ({ passwordHash: _hash, ...user }: UserRow): User => user;

/**
 * Añade a `scope` un hook que exige sesión válida y deja `req.userId`.
 * Las rutas registradas en ese scope quedan protegidas.
 */
export function requireAuth(scope: FastifyInstance, db: Db) {
  scope.addHook('onRequest', async (req: FastifyRequest) => {
    const token = readBearerToken(req.headers.authorization);
    const userId = token ? await resolveSession(db, token) : null;
    if (!userId) throw UNAUTHORIZED();
    req.userId = userId;
  });
}

interface AuthRoutesOptions {
  db: Db;
  rateLimitMax?: number;
  /** null: no hay correo configurado; «Olvidé mi contraseña» responde igual pero no envía nada. */
  mailer: Mailer | null;
  /** URL pública del front, para el enlace del correo. */
  appUrl: string;
}

export const authRoutes: FastifyPluginAsync<AuthRoutesOptions> = async (app, { db, rateLimitMax = 10, mailer, appUrl }) => {
  // Freno a la fuerza bruta: pocos intentos de entrar, crear cuenta o pedir enlaces por IP.
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_req, ctx) =>
      new HttpError(429, `Demasiados intentos. Espera ${Math.ceil(ctx.ttl / 60_000)} minutos e inténtalo de nuevo.`),
  });
  const limited = { config: { rateLimit: { max: rateLimitMax, timeWindow: '15 minutes' } } };

  const findByEmail = async (email: string) => (await db.select().from(users).where(eq(users.email, email)).limit(1))[0];

  app.post('/auth/register', limited, async (req, reply): Promise<AuthResponse> => {
    const input = parseInput(registerInputSchema, req.body);
    if (await findByEmail(input.email)) throw EMAIL_TAKEN();

    const passwordHash = await hashPassword(input.password);
    try {
      const { user, token } = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(users)
          .values({ id: createId('u'), name: input.name, email: input.email, passwordHash, createdAt: new Date().toISOString() })
          .returning();
        await tx.insert(settings).values({ userId: row!.id, ...DEFAULT_SETTINGS });
        return { user: row!, token: await createSession(tx, row!.id) };
      });
      return reply.code(201).send({ user: toUser(user), token });
    } catch (error) {
      throw isUniqueViolation(error) ? EMAIL_TAKEN() : error;
    }
  });

  app.post('/auth/login', limited, async (req): Promise<AuthResponse> => {
    const input = parseInput(loginInputSchema, req.body);
    const user = await findByEmail(input.email);
    // Verificar siempre (aunque el correo no exista) para no revelar qué correos tienen cuenta.
    const valid = await verifyPassword(input.password, user?.passwordHash ?? (await getDummyHash()));
    if (!user || !valid) throw BAD_CREDENTIALS();
    return { user: toUser(user), token: await createSession(db, user.id) };
  });

  app.post('/auth/logout', async (req, reply) => {
    const token = readBearerToken(req.headers.authorization);
    if (token) await deleteSession(db, token);
    return reply.code(204).send();
  });

  /**
   * «¿Olvidaste tu contraseña?». Responde 204 exista o no la cuenta, para no revelar qué correos están
   * registrados. El correo se envía después de responder: así la respuesta tarda lo mismo en los dos casos
   * y la pantalla no espera a Resend.
   */
  app.post('/auth/password/forgot', limited, async (req, reply) => {
    const { email } = parseInput(forgotPasswordInputSchema, req.body);
    const user = await findByEmail(email);
    const token = user ? await createPasswordReset(db, user.id) : null;

    if (user && token) {
      if (!mailer) {
        req.log.warn('Recuperar contraseña: no hay correo configurado (RESEND_API_KEY); no se envió el enlace.');
      } else {
        const link = `${appUrl}/restablecer-contrasena#token=${token}`;
        const message = passwordResetEmail({ to: user.email, name: user.name, link, minutes: RESET_TTL_MINUTES });
        void mailer
          .send(message)
          .catch((error) => req.log.error({ err: error, to: maskEmail(user.email) }, 'no se pudo enviar el correo para cambiar la contraseña'));
      }
    }
    return reply.code(204).send();
  });

  /**
   * Nueva contraseña con el enlace del correo. Cierra todas las sesiones abiertas (si alguien más tenía
   * acceso, lo pierde) y abre una nueva en este dispositivo: la usuaria entra directo a la app.
   */
  app.post('/auth/password/reset', limited, async (req): Promise<AuthResponse> => {
    const input = parseInput(resetPasswordInputSchema, req.body);
    // El hash es lento (scrypt): se calcula fuera de la transacción.
    const passwordHash = await hashPassword(input.password);

    const user = await db.transaction(async (tx) => {
      const userId = await consumePasswordReset(tx, input.token);
      if (!userId) return null;
      const [row] = await tx.update(users).set({ passwordHash }).where(eq(users.id, userId)).returning();
      if (!row) return null;
      await deleteAllSessions(tx, userId);
      await tx.delete(passwordResets).where(eq(passwordResets.userId, userId));
      return { row, token: await createSession(tx, userId) };
    });
    if (!user) throw RESET_LINK_INVALID();
    return { user: toUser(user.row), token: user.token };
  });

  // /auth/me necesita sesión: va en su propio scope protegido.
  await app.register(async (scope) => {
    requireAuth(scope, db);
    const currentUser = async (userId: string) => {
      const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      if (!user) throw UNAUTHORIZED();
      return user;
    };

    scope.get('/auth/me', async (req): Promise<User> => toUser(await currentUser(req.userId)));

    /**
     * Cambiar nombre y/o correo. El correo nuevo exige la contraseña actual.
     * Ojo: una contraseña incorrecta responde 400 con el error en el campo, NUNCA 401: el front
     * interpreta 401 como "sesión caducada" y cerraría la sesión.
     */
    scope.patch('/auth/me', async (req): Promise<User> => {
      const input = parseInput(updateAccountInputSchema, req.body);
      const user = await currentUser(req.userId);

      const emailChanged = input.email !== user.email;
      if (emailChanged) {
        if (!input.currentPassword) {
          throw new HttpError(400, 'Revisa los datos marcados.', {
            currentPassword: 'Escribe tu contraseña actual para cambiar el correo.',
          });
        }
        if (!(await verifyPassword(input.currentPassword, user.passwordHash))) {
          throw new HttpError(400, 'Revisa los datos marcados.', { currentPassword: 'La contraseña no es correcta.' });
        }
        if (await findByEmail(input.email)) throw EMAIL_TAKEN();
      }

      try {
        const [updated] = await db
          .update(users)
          .set({
            name: input.name,
            email: input.email,
            // undefined = no se envió (no cambia); null = se borró.
            ...(input.phone !== undefined && { phone: input.phone }),
          })
          .where(eq(users.id, user.id))
          .returning();
        return toUser(updated!);
      } catch (error) {
        throw isUniqueViolation(error) ? EMAIL_TAKEN() : error;
      }
    });
  });
};
