import { config } from '../config.js';
import { createDb, runMigrations } from './client.js';

/** `npm run db:migrate`: aplica las migraciones pendientes a DATABASE_URL. */
const db = createDb(config.databaseUrl);
await runMigrations(db);
await db.close();
console.log('Migraciones aplicadas.');
