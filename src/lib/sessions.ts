import { createHash, randomBytes } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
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

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function createSession(db: Db, userId: string, now = new Date()): string {
  const token = randomBytes(32).toString('base64url');
  // Aprovechar para limpiar las sesiones vencidas de esta usuaria.
  db.delete(sessions)
    .where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, now.toISOString())))
    .run();
  db.insert(sessions)
    .values({
      id: hashToken(token),
      userId,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
    })
    .run();
  return token;
}

/** Devuelve el id de la usuaria si el token es válido (y renueva la sesión si hace falta). */
export function resolveSession(db: Db, token: string, now = new Date()): string | null {
  const id = hashToken(token);
  const session = db.select().from(sessions).where(eq(sessions.id, id)).get();
  if (!session) return null;

  const expiresAt = new Date(session.expiresAt).getTime();
  if (expiresAt <= now.getTime()) {
    db.delete(sessions).where(eq(sessions.id, id)).run();
    return null;
  }
  if (expiresAt - now.getTime() < RENEW_WHEN_LEFT_MS) {
    db.update(sessions)
      .set({ expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString() })
      .where(eq(sessions.id, id))
      .run();
  }
  return session.userId;
}

export function deleteSession(db: Db, token: string) {
  db.delete(sessions).where(eq(sessions.id, hashToken(token))).run();
}

/** Lee el token de `Authorization: Bearer <token>`. */
export function readBearerToken(header: string | undefined): string | null {
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1] ?? null;
}
