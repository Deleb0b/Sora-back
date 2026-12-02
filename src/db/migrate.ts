import { config } from '../config.js';
import { createDb, runMigrations } from './client.js';

/** `npm run db:migrate`: aplica las migraciones pendientes a DATABASE_URL. */
const db = createDb(config.databaseUrl);
runMigrations(db);
db.close();
console.log(`Migraciones aplicadas en ${config.databaseUrl}`);
