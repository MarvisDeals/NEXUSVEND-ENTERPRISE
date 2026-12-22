
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { databaseSchema } from "./schema.js";

export function createDb(connectionString: string) {
  const pool = new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000
  });

  const db = drizzle({
    client: pool,
    schema: databaseSchema
  });

  return {
    db,

    close: async (): Promise<void> => {
      await pool.end();
    }
  };
}
