import { createHash, randomBytes } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import type { Queryable } from '../db/client.js';
import { sessions } from '../db/schema.js';

/**
 * Sesiones con token opaco (no JWT): el token se guarda hasheado en la base, así cerrar sesión
 * lo invalida al instante y se puede revocar desde el servidor.
 *
 * Duran 90 días y se renuevan solas al usarse (cuando les quedan menos de 60).
 * En una app de emergencia no queremos que la sesión caduque justo cuando hace falta el SOS.
 */

const DAY = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 90 * DAY;
const RENEW_WHEN_LEFT_MS = 60 * DAY;

/** SHA-256 en hex. Se usa para los tokens de sesión y los de restablecer contraseña. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** `db` puede ser una transacción (p. ej. al restablecer la contraseña). */
export async function createSession(db: Queryable, userId: string, now = new Date()): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  // Aprovechar para limpiar las sesiones vencidas de esta usuaria.
  await db.delete(sessions).where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, now.toISOString())));
  await db.insert(sessions).values({
    id: hashToken(token),
    userId,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
  });
  return token;
}

/** Devuelve el id de la usuaria si el token es válido (y renueva la sesión si hace falta). */
export async function resolveSession(db: Queryable, token: string, now = new Date()): Promise<string | null> {
  const id = hashToken(token);
  const [session] = await db.select().from(sessions).where(eq(sessions.id, id)).limit(1);
  if (!session) return null;

  const expiresAt = new Date(session.expiresAt).getTime();
  if (expiresAt <= now.getTime()) {
    await db.delete(sessions).where(eq(sessions.id, id));
    return null;
  }
  if (expiresAt - now.getTime() < RENEW_WHEN_LEFT_MS) {
    await db
      .update(sessions)
      .set({ expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString() })
      .where(eq(sessions.id, id));
  }
  return session.userId;
}

export async function deleteSession(db: Queryable, token: string) {
  await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
}

/** Cierra todas las sesiones de una usuaria (p. ej. al cambiar la contraseña con un enlace del correo). */
export async function deleteAllSessions(db: Queryable, userId: string) {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

/** Lee el token de `Authorization: Bearer <token>`. */
export function readBearerToken(header: string | undefined): string | null {
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1] ?? null;
}
