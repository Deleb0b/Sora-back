import { buildApp } from './app.js';
import { config } from './config.js';
import { createDb, runMigrations } from './db/client.js';

const db = createDb(config.databaseUrl);
runMigrations(db);

const app = await buildApp({
  db,
  logger: {
    level: config.logLevel,
    // No registrar cuerpos: llevan teléfonos y ubicaciones.
    redact: ['req.headers.authorization', 'req.headers.cookie'],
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
