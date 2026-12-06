import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { MIGRATIONS_FOLDER, type Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';

/**
 * PostgreSQL en memoria con PGlite (Postgres compilado a WASM): las pruebas usan el mismo SQL y las
 * mismas migraciones que Neon, sin instalar ni levantar un servidor.
 */
export async function createTestDb(): Promise<Db> {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return Object.assign(db, { close: () => client.close() }) as unknown as Db;
}
