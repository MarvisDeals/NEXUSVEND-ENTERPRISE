
export class TestDatabaseUrlError extends Error {
  constructor(message: string) {
    super(message);

    this.name = "TestDatabaseUrlError";
  }
}

export function assertTestDatabaseUrl(
  url: string | undefined
): asserts url is string {
  if (!url) {
    throw new TestDatabaseUrlError(
      "TEST_DATABASE_URL is required."
    );
  }

  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    throw new TestDatabaseUrlError(
      "TEST_DATABASE_URL must be a valid PostgreSQL URL."
    );
  }

  if (
    parsed.protocol !== "postgres:" &&
    parsed.protocol !== "postgresql:"
  ) {
    throw new TestDatabaseUrlError(
      "TEST_DATABASE_URL must use postgres: or postgresql:."
    );
  }

  const databaseName = parsed.pathname.replace(/^\/+/, "");

  if (
    databaseName.length <= 5 ||
    !databaseName.endsWith("_test")
  ) {
    throw new TestDatabaseUrlError(
      "TEST_DATABASE_URL database name must contain more than five characters and end with _test."
    );
  }

  const hostname = parsed.hostname.toLowerCase();

  if (
    hostname.endsWith(".supabase.co") ||
    hostname.endsWith(".supabase.com")
  ) {
    throw new TestDatabaseUrlError(
      "TEST_DATABASE_URL cannot point to a Supabase host."
    );
  }
}
