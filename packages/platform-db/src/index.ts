/**
 * @platform/db: the PostgreSQL connection and the migrations runner.
 *
 * Each module owns its tables (prefixed with its ID) and ships its own SQL
 * migrations folder. The runner applies them, recording each module's progress
 * in its own `<module>_migrations` table, so modules never collide.
 */
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

export type Database = NodePgDatabase<Record<string, never>>;

export interface DbHandle {
  db: Database;
  pool: pg.Pool;
  close(): Promise<void>;
}

export interface ConnectOptions {
  /** e.g. `postgres://user:pass@localhost:5432/platform`. */
  url: string;
  /** Pool size. Default 10. */
  max?: number;
}

export function connect(options: ConnectOptions): DbHandle {
  if (!/^postgres(ql)?:\/\//.test(options.url)) throw new Error("DATABASE_URL must be a postgres:// URL.");
  const pool = new pg.Pool({ connectionString: options.url, max: options.max ?? 10 });
  return { db: drizzle(pool), pool, close: () => pool.end() };
}

export interface ModuleMigrations {
  moduleId: string;
  /** Absolute path to the folder drizzle-kit generated. */
  folder: string;
}

/** Applies every pending migration for each module, in order. Safe to run on every start. */
export async function runMigrations(db: Database, modules: ModuleMigrations[]): Promise<void> {
  for (const m of modules) {
    if (!/^[a-z][a-z0-9]{1,30}$/.test(m.moduleId)) throw new Error(`Module ID "${m.moduleId}" isn't valid.`);
    await migrate(db, { migrationsFolder: m.folder, migrationsTable: `${m.moduleId}_migrations`, migrationsSchema: "public" });
  }
}
