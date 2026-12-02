import { eq } from 'drizzle-orm';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Db } from '../db/client.js';
import { DEFAULT_SETTINGS } from '../db/defaults.js';
import { settings, users, type UserRow } from '../db/schema.js';
import { HttpError, isUniqueViolation, parseInput } from '../lib/errors.js';
import { createId } from '../lib/ids.js';
import { getDummyHash, hashPassword, verifyPassword } from '../lib/password.js';
import { createSession, deleteSession, readBearerToken, resolveSession } from '../lib/sessions.js';
import {
  loginInputSchema,
  registerInputSchema,
  updateAccountInputSchema,
  type AuthResponse,
  type User,
} from '../schemas/auth.schema.js';

/**
 * Cuentas y sesión.
 *   POST /auth/register   crear cuenta → 201 { user, token }   (409 correo en uso)
 *   POST /auth/login      entrar → { user, token }             (401 datos incorrectos)
 *   POST /auth/logout     cerrar esta sesión → 204
 *   GET  /auth/me         cuenta de la sesión actual
 *   PATCH /auth/me        cambiar nombre y/o correo (el correo exige la contraseña actual)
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

const toUser = ({ passwordHash: _hash, ...user }: UserRow): User => user;

/**
 * Añade a `scope` un hook que exige sesión válida y deja `req.userId`.
 * Las rutas registradas en ese scope quedan protegidas.
 */
export function requireAuth(scope: FastifyInstance, db: Db) {
  scope.addHook('onRequest', async (req: FastifyRequest) => {
    const token = readBearerToken(req.headers.authorization);
    const userId = token ? resolveSession(db, token) : null;
    if (!userId) throw UNAUTHORIZED();
    req.userId = userId;
  });
}

export const authRoutes: FastifyPluginAsync<{ db: Db; rateLimitMax?: number }> = async (app, { db, rateLimitMax = 10 }) => {
  // Freno a la fuerza bruta: pocos intentos de entrar o crear cuenta por IP.
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_req, ctx) =>
      new HttpError(429, `Demasiados intentos. Espera ${Math.ceil(ctx.ttl / 60_000)} minutos e inténtalo de nuevo.`),
  });
  const limited = { config: { rateLimit: { max: rateLimitMax, timeWindow: '15 minutes' } } };

  app.post('/auth/register', limited, async (req, reply): Promise<AuthResponse> => {
    const input = parseInput(registerInputSchema, req.body);
    if (db.select({ id: users.id }).from(users).where(eq(users.email, input.email)).get()) throw EMAIL_TAKEN();

    const passwordHash = await hashPassword(input.password);
    try {
      const user = db.transaction((tx) => {
        const row = tx
          .insert(users)
          .values({ id: createId('u'), name: input.name, email: input.email, passwordHash, createdAt: new Date().toISOString() })
          .returning()
          .get();
        tx.insert(settings).values({ userId: row.id, ...DEFAULT_SETTINGS }).run();
        return row;
      });
      return reply.code(201).send({ user: toUser(user), token: createSession(db, user.id) });
    } catch (error) {
      throw isUniqueViolation(error) ? EMAIL_TAKEN() : error;
    }
  });

  app.post('/auth/login', limited, async (req): Promise<AuthResponse> => {
    const input = parseInput(loginInputSchema, req.body);
    const user = db.select().from(users).where(eq(users.email, input.email)).get();
    // Verificar siempre (aunque el correo no exista) para no revelar qué correos tienen cuenta.
    const valid = await verifyPassword(input.password, user?.passwordHash ?? (await getDummyHash()));
    if (!user || !valid) throw BAD_CREDENTIALS();
    return { user: toUser(user), token: createSession(db, user.id) };
  });

  app.post('/auth/logout', async (req, reply) => {
    const token = readBearerToken(req.headers.authorization);
    if (token) deleteSession(db, token);
    return reply.code(204).send();
  });

  // /auth/me necesita sesión: va en su propio scope protegido.
  await app.register(async (scope) => {
    requireAuth(scope, db);
    const currentUser = (userId: string) => {
      const user = db.select().from(users).where(eq(users.id, userId)).get();
      if (!user) throw UNAUTHORIZED();
      return user;
    };

    scope.get('/auth/me', async (req): Promise<User> => toUser(currentUser(req.userId)));

    /**
     * Cambiar nombre y/o correo. El correo nuevo exige la contraseña actual.
     * Ojo: una contraseña incorrecta responde 400 con el error en el campo, NUNCA 401: el front
     * interpreta 401 como "sesión caducada" y cerraría la sesión.
     */
    scope.patch('/auth/me', async (req): Promise<User> => {
      const input = parseInput(updateAccountInputSchema, req.body);
      const user = currentUser(req.userId);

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
        if (db.select({ id: users.id }).from(users).where(eq(users.email, input.email)).get()) throw EMAIL_TAKEN();
      }

      try {
        const updated = db
          .update(users)
          .set({
            name: input.name,
            email: input.email,
            // undefined = no se envió (no cambia); null = se borró.
            ...(input.phone !== undefined && { phone: input.phone }),
          })
          .where(eq(users.id, user.id))
          .returning()
          .get()!;
        return toUser(updated);
      } catch (error) {
        throw isUniqueViolation(error) ? EMAIL_TAKEN() : error;
      }
    });
  });
};
