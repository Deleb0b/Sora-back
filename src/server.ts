import { count } from 'drizzle-orm';
import { buildApp } from './app.js';
import { config } from './config.js';
import { createDb, runMigrations } from './db/client.js';
import { users } from './db/schema.js';
import { seed } from './db/seed.js';
import { webhookSecret } from './notifications/telegramBot.js';

const db = createDb(config.databaseUrl);
await runMigrations(db);

// Con SEED_DEMO_IF_EMPTY=true, si la base está vacía (p. ej. recién creada en Neon) se cargan las cuentas de
// demostración para que la demo tenga con qué entrar. Con datos ya guardados no hace nada.
const [{ n: userCount } = { n: 0 }] = await db.select({ n: count() }).from(users);
if (config.seedDemoIfEmpty && userCount === 0) {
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
  await db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

try {
  await app.listen({ port: config.port, host: config.host });
} catch (error) {
  app.log.error(error);
  await db.close();
  process.exit(1);
}

// Recibir mensajes del bot: webhook si hay URL pública (Render), long polling si no (desarrollo).
// En dry-run no hay bot real con quien hablar.
if (app.telegramBot && config.telegram.token && !config.dryRun) {
  await app.telegramBot.listen({ publicUrl: config.telegram.publicUrl, secret: webhookSecret(config.telegram.token) });
}
