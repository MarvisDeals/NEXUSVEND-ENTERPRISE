
import {
  describe,
  expect,
  it
} from "vitest";

import {
  assertTestDatabaseUrl,
  TestDatabaseUrlError
} from "./guard.js";

const password = "secret-password-must-never-appear";

function expectRejectedWithoutPassword(
  url: string | undefined
): void {
  try {
    assertTestDatabaseUrl(url);

    throw new Error("Expected database URL rejection.");
  } catch (error) {
    expect(error).toBeInstanceOf(TestDatabaseUrlError);

    expect((error as Error).message).not.toContain(password);
  }
}

describe("assertTestDatabaseUrl", () => {
  it("accepts a local PostgreSQL test database", () => {
    expect(() =>
      assertTestDatabaseUrl(
        `postgresql://u:${password}@localhost:5432/nexusvend_test`
      )
    ).not.toThrow();
  });

  it("rejects an undefined URL", () => {
    expectRejectedWithoutPassword(undefined);
  });

  it("rejects the nexusvend database", () => {
    expectRejectedWithoutPassword(
      `postgresql://u:${password}@localhost:5432/nexusvend`
    );
  });

  it("rejects the postgres database", () => {
    expectRejectedWithoutPassword(
      `postgresql://u:${password}@localhost:5432/postgres`
    );
  });

  it("rejects the test database", () => {
    expectRejectedWithoutPassword(
      `postgresql://u:${password}@localhost:5432/test`
    );
  });

  it("rejects _test because the database name is too short", () => {
    expectRejectedWithoutPassword(
      `postgresql://u:${password}@localhost:5432/_test`
    );
  });

  it("rejects Supabase database hosts", () => {
    expectRejectedWithoutPassword(
      `postgresql://u:${password}@xyz.supabase.co:5432/nexusvend_test`
    );
  });

  it("rejects Supabase pooler hosts", () => {
    expectRejectedWithoutPassword(
      `postgresql://u:${password}@aws-0-eu.pooler.supabase.com:5432/nexusvend_test`
    );
  });

  it("rejects non-PostgreSQL protocols", () => {
    expectRejectedWithoutPassword(
      `mysql://u:${password}@localhost:3306/nexusvend_test`
    );
  });

  it("rejects malformed URLs without exposing their content", () => {
    expectRejectedWithoutPassword(
      `not-a-url-${password}`
    );
  });
});
