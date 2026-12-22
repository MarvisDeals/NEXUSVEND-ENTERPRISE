
import {
  readdir,
  readFile
} from "node:fs/promises";

import {
  dirname,
  resolve
} from "node:path";

import {
  fileURLToPath
} from "node:url";

import {
  Client
} from "pg";

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);

    this.name = "MigrationError";
  }
}

/**
 * Resolves the migrations directory relative to the module.
 *
 * Source:
 * packages/db/src/migrate.ts
 * -> packages/db/migrations
 *
 * Compiled:
 * packages/db/dist/migrate.js
 * -> packages/db/migrations
 */
export function resolveMigrationsDirectory(
  moduleUrl: string
): string {
  const moduleDirectory = dirname(
    fileURLToPath(moduleUrl)
  );

  const packageRoot = resolve(
    moduleDirectory,
    ".."
  );

  return resolve(
    packageRoot,
    "migrations"
  );
}

async function initializeMigrationTable(
  client: Client
): Promise<void> {
  await client.query("BEGIN");

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    await client.query(`
      ALTER TABLE schema_migrations
      ENABLE ROW LEVEL SECURITY
    `);

    await client.query("COMMIT");
  } catch {
    await client.query("ROLLBACK");

    throw new MigrationError(
      "Failed to initialize schema_migrations."
    );
  }
}

async function migrateOne(
  client: Client,
  migrationDirectory: string,
  filename: string
): Promise<void> {
  let sql: string;

  try {
    sql = await readFile(
      resolve(migrationDirectory, filename),
      "utf8"
    );
  } catch {
    throw new MigrationError(
      `Unable to read migration file: ${filename}`
    );
  }

  await client.query("BEGIN");

  try {
    await client.query(sql);

    await client.query(
      `
        INSERT INTO schema_migrations (name)
        VALUES ($1)
      `,
      [filename]
    );

    await client.query("COMMIT");
  } catch {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the safe migration error below.
    }

    throw new MigrationError(
      `Migration failed: ${filename}`
    );
  }
}

export async function runMigrations(
  connectionString: string
): Promise<{ applied: string[] }> {
  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 10_000
  });

  let connected = false;

  try {
    await client.connect();

    connected = true;

    await initializeMigrationTable(client);

    const migrationDirectory =
      resolveMigrationsDirectory(import.meta.url);

    let filenames: string[];

    try {
      filenames = (await readdir(migrationDirectory))
        .filter((filename) => filename.endsWith(".sql"))
        .sort((a, b) => a.localeCompare(b));
    } catch {
      throw new MigrationError(
        "Unable to read the migrations directory."
      );
    }

    const existing = await client.query<{ name: string }>(
      "SELECT name FROM schema_migrations"
    );

    const appliedNames = new Set(
      existing.rows.map((row) => row.name)
    );

    const applied: string[] = [];

    for (const filename of filenames) {
      if (appliedNames.has(filename)) {
        continue;
      }

      await migrateOne(
        client,
        migrationDirectory,
        filename
      );

      applied.push(filename);
    }

    return { applied };
  } catch (error) {
    if (error instanceof MigrationError) {
      throw error;
    }

    throw new MigrationError(
      "Database migration failed. Check the database connection and migration configuration."
    );
  } finally {
    if (connected) {
      try {
        await client.end();
      } catch {
        // Do not expose connection details during cleanup.
      }
    }
  }
}
