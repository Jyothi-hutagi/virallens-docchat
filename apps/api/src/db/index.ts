import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { schemaSql } from "./schema.js";

export type Row = Record<string, any>;

export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface Db extends Queryable {
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

async function createPglite(dataDir: string | undefined): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { vector } = await import("@electric-sql/pglite-pgvector");
  if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
  const pg = await PGlite.create({ dataDir, extensions: { vector } });
  return {
    query: async (sql, params) => ({ rows: (await pg.query(sql, params)).rows as any[] }),
    exec: async (sql) => {
      await pg.exec(sql);
    },
    transaction: (fn) =>
      pg.transaction((tx) =>
        fn({ query: async (sql, params) => ({ rows: (await tx.query(sql, params)).rows as any[] }) }),
      ),
    close: () => pg.close(),
  };
}

async function createPostgres(url: string): Promise<Db> {
  const { default: pgLib } = await import("pg");
  const pool = new pgLib.Pool({ connectionString: url, max: 10 });
  return {
    query: async (sql, params) => ({ rows: (await pool.query(sql, params as any[])).rows }),
    exec: async (sql) => {
      await pool.query(sql);
    },
    transaction: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({
          query: async (sql, params) => ({ rows: (await client.query(sql, params as any[])).rows }),
        });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/** `memory: true` gives an isolated in-memory database (used by tests). */
export async function createDb(opts: { memory?: boolean } = {}): Promise<Db> {
  const db = config.DATABASE_URL && !opts.memory
    ? await createPostgres(config.DATABASE_URL)
    : await createPglite(opts.memory ? undefined : path.join(config.DATA_DIR, "pg"));
  await db.exec(schemaSql());
  return db;
}

export const toVector = (v: number[]) => `[${v.join(",")}]`;
