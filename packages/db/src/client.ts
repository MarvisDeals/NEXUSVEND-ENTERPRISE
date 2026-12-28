import {
  eq
} from "drizzle-orm";

import {
  drizzle
} from "drizzle-orm/node-postgres";

import {
  Pool
} from "pg";

import {
  databaseSchema,
  users
} from "./schema.js";

export function createDb(
  connectionString: string
) {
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

  async function findUserById(
    userId: string
  ) {
    const result = await db
      .select({
        id: users.id,
        phone: users.phone,
        createdAt: users.createdAt
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    return result[0] ?? null;
  }

  return {
    db,
    findUserById,

    close: async () => {
      await pool.end();
    }
  };
}