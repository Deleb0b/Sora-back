import { randomBytes } from 'node:crypto';
import { desc, eq, lt, or } from 'drizzle-orm';
import type { Queryable } from '../db/client.js';
import { passwordResets } from '../db/schema.js';
import { hashToken } from './sessions.js';

/**
 * Enlaces para restablecer la contraseña.
 *
 * - El token (256 bits) solo viaja en el correo; en la base se guarda su SHA-256, igual que las sesiones.
 * - Caduca a los 30 minutos y sirve una sola vez: se borra al usarse.
 * - Pedir uno nuevo invalida los anteriores de esa usuaria.
 * - Como mucho un correo por minuto por cuenta, para que nadie pueda llenarle el buzón a otra persona.
 */

export const RESET_TTL_MINUTES = 30;
const RESET_TTL_MS = RESET_TTL_MINUTES * 60_000;
const MIN_INTERVAL_MS = 60_000;

/**
 * Crea un enlace nuevo y devuelve su token, o `null` si ya se pidió uno hace menos de un minuto
 * (en ese caso no se manda otro correo, pero la API responde igual).
 */
export async function createPasswordReset(db: Queryable, userId: string, now = new Date()): Promise<string | null> {
  const [latest] = await db
    .select({ createdAt: passwordResets.createdAt })
    .from(passwordResets)
    .where(eq(passwordResets.userId, userId))
    .orderBy(desc(passwordResets.createdAt))
    .limit(1);
  if (latest && now.getTime() - new Date(latest.createdAt).getTime() < MIN_INTERVAL_MS) return null;

  const token = randomBytes(32).toString('base64url');
  // Los anteriores de esta usuaria dejan de servir; de paso se limpian los vencidos de todas.
  await db
    .delete(passwordResets)
    .where(or(eq(passwordResets.userId, userId), lt(passwordResets.expiresAt, now.toISOString())));
  await db.insert(passwordResets).values({
    id: hashToken(token),
    userId,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + RESET_TTL_MS).toISOString(),
  });
  return token;
}

/**
 * Usa un enlace: lo borra y devuelve el id de su usuaria, o `null` si no existe, ya se usó o caducó.
 * Va dentro de la transacción que cambia la contraseña: si algo falla, el enlace sigue sirviendo.
 */
export async function consumePasswordReset(db: Queryable, token: string, now = new Date()): Promise<string | null> {
  const [reset] = await db.delete(passwordResets).where(eq(passwordResets.id, hashToken(token))).returning();
  if (!reset || new Date(reset.expiresAt).getTime() <= now.getTime()) return null;
  // Cualquier otro enlace pendiente de la misma usuaria deja de servir.
  await db.delete(passwordResets).where(eq(passwordResets.userId, reset.userId));
  return reset.userId;
}
