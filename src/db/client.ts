import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import * as schema from './schema.js';

export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

/**
 * Lo que necesitan las rutas para consultar: la base o una transacción (`db.transaction(async (tx) => …)`).
 * Es el tipo común a node-postgres (servidor) y PGlite (pruebas, ver test/db.ts).
 */
export type Queryable = PgDatabase<PgQueryResultHKT, typeof schema>;

export type Db = Queryable & { close: () => Promise<void> };

/**
 * Conexión a PostgreSQL (Neon en producción) con un pool de node-postgres.
 * `url` es la cadena de conexión de Neon, p. ej. `postgresql://usuario:clave@ep-xxx-pooler.neon.tech/sora?sslmode=require`.
 */
export function createDb(url: string): Db {
  if (!url) {
    throw new Error(
      'Falta DATABASE_URL: la cadena de conexión de PostgreSQL (Neon). Ver .env.example y la sección «Base de datos» del README.',
    );
  }
  const pool = new pg.Pool({ connectionString: url, max: 10, idleTimeoutMillis: 30_000 });
  const db = drizzle(pool, { schema });
  return Object.assign(db, { close: () => pool.end() });
}

/** Aplica las migraciones pendientes de la carpeta `drizzle/`. */
export async function runMigrations(db: Db) {
  await migrate(db as unknown as NodePgDatabase<typeof schema>, { migrationsFolder: MIGRATIONS_FOLDER });
}
