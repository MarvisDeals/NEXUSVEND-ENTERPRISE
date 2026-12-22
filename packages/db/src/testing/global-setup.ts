
import {
  existsSync
} from "node:fs";

import {
  dirname,
  resolve
} from "node:path";

import {
  fileURLToPath
} from "node:url";

import process from "node:process";

import {
  runMigrations
} from "../migrate.js";

import {
  assertTestDatabaseUrl
} from "./guard.js";

export async function setup(): Promise<void> {
  const packageRoot = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../.."
  );

  const envFile = resolve(
    packageRoot,
    ".env.local"
  );

  if (existsSync(envFile)) {
    try {
      // Node.js 24 loadEnvFile does not overwrite
      // variables that already exist in process.env.
      process.loadEnvFile(envFile);
    } catch {
      throw new Error(
        "Unable to load packages/db/.env.local."
      );
    }
  }

  const testDatabaseUrl =
    process.env["TEST_DATABASE_URL"];

  // Guard executes before runMigrations can connect.
  assertTestDatabaseUrl(testDatabaseUrl);

  try {
    await runMigrations(testDatabaseUrl);
  } catch (error) {
    const reason =
      error instanceof Error
        ? error.message
        : "Unknown migration failure.";

    throw new Error(
      `Database test setup failed for TEST_DATABASE_URL. ${reason}`
    );
  }
}
