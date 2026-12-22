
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
} from "../dist/migrate.js";

const scriptDirectory = dirname(
  fileURLToPath(import.meta.url)
);

const packageRoot = resolve(
  scriptDirectory,
  ".."
);

const envFile = resolve(
  packageRoot,
  ".env.local"
);

async function main() {
  if (existsSync(envFile)) {
    try {
      // Node 24 preserves variables already present
      // in process.env.
      process.loadEnvFile(envFile);
    } catch {
      throw new Error(
        "Unable to load packages/db/.env.local."
      );
    }
  }

  const directUrl = process.env["DIRECT_URL"];

  if (!directUrl) {
    throw new Error(
      "Missing required environment variable: DIRECT_URL."
    );
  }

  const result = await runMigrations(directUrl);

  if (result.applied.length === 0) {
    console.log("Database is already up to date.");
    console.log("Applied migrations: 0");
    return;
  }

  console.log("Successfully applied migrations:");

  for (const filename of result.applied) {
    console.log(`- ${filename}`);
  }

  console.log(
    `Applied migrations: ${result.applied.length}`
  );
}

main().catch((error) => {
  const message =
    error instanceof Error
      ? error.message
      : "Unknown migration failure.";

  console.error(message);

  process.exitCode = 1;
});
