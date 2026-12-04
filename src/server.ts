import { count } from 'drizzle-orm';
import { buildApp } from './app.js';
import { config } from './config.js';
import { createDb, runMigrations } from './db/client.js';
import { users } from './db/schema.js';
import { seed } from './db/seed.js';
import { webhookSecret } from './notifications/telegramBot.js';

const db = createDb(config.databaseUrl);
runMigrations(db);

// Plan gratis de Render: la base se borra en cada reinicio. Con SEED_DEMO_IF_EMPTY=true se recargan
// las cuentas de demostración para que la demo siempre tenga con qué entrar.
if (config.seedDemoIfEmpty && (db.select({ n: count() }).from(users).get()?.n ?? 0) === 0) {
  await seed(db);
  console.log('Base vacía: se cargaron las cuentas de demostración.');
}

const app = await buildApp({
  db,
  logger: {
    level: config.logLevel,
    // No registrar cuerpos: llevan teléfonos y ubicaciones. Tampoco cabeceras con secretos.
    redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-telegram-bot-api-secret-token"]'],
  },
});

const shutdown = async () => {
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

try {
  await app.listen({ port: config.port, host: config.host });
} catch (error) {
  app.log.error(error);
  db.close();
  process.exit(1);
}

// Recibir mensajes del bot: webhook si hay URL pública (Render), long polling si no (desarrollo).
// En dry-run no hay bot real con quien hablar.
if (app.telegramBot && config.telegram.token && !config.dryRun) {
  await app.telegramBot.listen({ publicUrl: config.telegram.publicUrl, secret: webhookSecret(config.telegram.token) });
}
