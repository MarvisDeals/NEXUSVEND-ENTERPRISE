
import {
  existsSync
} from "node:fs";

import {
  dirname,
  resolve
} from "node:path";

import {
  fileURLToPath,
  pathToFileURL
} from "node:url";

import {
  describe,
  expect,
  it
} from "vitest";

import {
  resolveMigrationsDirectory
} from "../migrate.js";

describe("migration directory resolution", () => {
  const testDirectory = dirname(
    fileURLToPath(import.meta.url)
  );

  const packageRoot = resolve(
    testDirectory,
    "../.."
  );

  const expectedDirectory = resolve(
    packageRoot,
    "migrations"
  );

  it("resolves the migration directory from src execution", () => {
    const sourceModuleUrl = new URL(
      "../migrate.ts",
      import.meta.url
    ).href;

    expect(
      resolveMigrationsDirectory(sourceModuleUrl)
    ).toBe(expectedDirectory);

    expect(existsSync(expectedDirectory)).toBe(true);
  });

  it("resolves the same directory from compiled dist execution", () => {
    const compiledModuleUrl = pathToFileURL(
      resolve(packageRoot, "dist", "migrate.js")
    ).href;

    expect(
      resolveMigrationsDirectory(compiledModuleUrl)
    ).toBe(expectedDirectory);

    expect(existsSync(expectedDirectory)).toBe(true);
  });
});
