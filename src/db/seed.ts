import { sql } from 'drizzle-orm';
import { pathToFileURL } from 'node:url';
import { config } from '../config.js';
import { hashPassword } from '../lib/password.js';
import { newLinkToken } from '../notifications/telegramBot.js';
import type { SosAlert } from '../schemas/alert.schema.js';
import { createDb, runMigrations, type Db } from './client.js';
import { DEFAULT_SETTINGS } from './defaults.js';
import { alerts, contacts, passwordResets, sessions, settings, users, type AlertRow, type ContactRow } from './schema.js';

/**
 * Datos de demostración (los mismos que la API simulada del front, src/mocks/db.ts):
 *
 *   demo@sora.app    / sora1234   3 contactos (sin vincular a Telegram) y 34 alertas
 *   prueba@sora.app  / sora1234   cuenta vacía (sirve para ver que cada usuaria solo ve lo suyo)
 *
 * Son credenciales de desarrollo: NUNCA se cargan en producción.
 *
 *   npm run db:seed    borra todos los datos y carga estos
 *   npm run db:reset   además borra todas las tablas (schemas public y drizzle) y aplica las migraciones desde cero
 */

export const DEMO_PASSWORD = 'sora1234';
export const DEMO_USERS = {
  demo: { id: 'u-demo', name: 'Demo Sora', email: 'demo@sora.app' },
  prueba: { id: 'u-prueba', name: 'Cuenta de prueba', email: 'prueba@sora.app' },
} as const;

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

function demoContacts(userId: string): ContactRow[] {
  // Sin vincular a Telegram: cada uno tiene su enlace para probar el flujo de «Compartir enlace».
  // Nunca se inventan chats: un aviso a un chat falso iría a dar a otra persona o fallaría.
  const base = [
    { id: 'c-1', name: 'Mamá', phone: '4431234567', relation: 'familia', isPrimary: true, available: true, createdAt: minutesAgo(60 * 24 * 30) },
    { id: 'c-2', name: 'Fer López', phone: '4439876543', relation: 'amistad', isPrimary: false, available: true, createdAt: minutesAgo(60 * 24 * 12) },
    { id: 'c-3', name: 'Ana Ruiz', phone: '4435550101', relation: 'trabajo', isPrimary: false, available: false, createdAt: minutesAgo(60 * 24 * 3) },
  ] as const;
  return base.map((c) => ({ ...c, userId, telegramChatId: null, telegramLinkedAt: null, telegramLinkToken: newLinkToken() }));
}

function demoAlerts(userId: string): AlertRow[] {
  const messages = ['Necesito ayuda, esta es mi ubicación.', 'Me siento insegura, por favor llámame.', 'Alerta de prueba.'];
  const statuses: SosAlert['status'][] = ['resuelta', 'cancelada', 'resuelta', 'enviada'];
  // 34 alertas espaciadas ~1.5 días para que el historial tenga varias páginas.
  return Array.from({ length: 34 }, (_, i) => {
    const hasLocation = i % 3 !== 0;
    return {
      id: `alerta-${34 - i}`,
      userId,
      createdAt: minutesAgo(90 + i * 2_100),
      status: i === 0 ? 'resuelta' : statuses[i % statuses.length]!,
      message: messages[i % messages.length]!,
      lat: hasLocation ? 19.7008 + i * 0.001 : null,
      lng: hasLocation ? -101.1844 - i * 0.001 : null,
      contactsNotified: (i % 3) + 1,
    };
  });
}

export async function seed(db: Db) {
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const createdAt = minutesAgo(60 * 24 * 60);
  const { demo, prueba } = DEMO_USERS;

  await db.transaction(async (tx) => {
    // alert_deliveries se borra en cascada con alerts.
    for (const table of [passwordResets, sessions, alerts, contacts, settings, users]) await tx.delete(table);
    await tx.insert(users).values([demo, prueba].map((u) => ({ ...u, passwordHash, createdAt })));
    await tx.insert(settings).values([demo, prueba].map((u) => ({ userId: u.id, ...DEFAULT_SETTINGS })));
    await tx.insert(contacts).values(demoContacts(demo.id));
    await tx.insert(alerts).values(demoAlerts(demo.id));
  });
}

/**
 * Borra TODAS las tablas (incluido el registro de migraciones de Drizzle, en el schema `drizzle`) para
 * volver a crearlas. Solo para desarrollo: nunca contra la base de producción.
 */
async function dropAllTables(db: Db) {
  await db.execute(sql`drop schema if exists drizzle cascade`);
  await db.execute(sql`drop schema if exists public cascade`);
  await db.execute(sql`create schema public`);
}

// Ejecutado directamente: `npm run db:seed` o `npm run db:reset` (con --reset).
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.env.NODE_ENV === 'production') {
    console.error('No se cargan datos de demostración en producción.');
    process.exit(1);
  }
  const db = createDb(config.databaseUrl);
  if (process.argv.includes('--reset')) await dropAllTables(db);
  await runMigrations(db);
  await seed(db);
  await db.close();
  console.log('Datos de demostración cargados.');
  console.log(`Cuentas: ${DEMO_USERS.demo.email} y ${DEMO_USERS.prueba.email} (contraseña: ${DEMO_PASSWORD})`);
}
