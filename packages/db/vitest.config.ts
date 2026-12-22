
import {
  dirname,
  resolve
} from "node:path";

import {
  fileURLToPath
} from "node:url";

import {
  defineConfig
} from "vitest/config";

const packageDirectory = dirname(
  fileURLToPath(import.meta.url)
);

export default defineConfig({
  test: {
    globalSetup: [
      resolve(
        packageDirectory,
        "src/testing/global-setup.ts"
      )
    ],

    include: [
      "src/**/*.test.ts"
    ],

    testTimeout: 30_000,

    hookTimeout: 120_000,

    restoreMocks: true,

    clearMocks: true
  }
});
