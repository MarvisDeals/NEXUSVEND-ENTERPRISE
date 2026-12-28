
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it
} from "vitest";

import {
  drizzle,
  type NodePgDatabase
} from "drizzle-orm/node-postgres";

import {
  Pool,
  type PoolClient
} from "pg";

import {
  databaseSchema,
  otpChallenges,
  sessions,
  users
} from "../schema.js";

import {
  assertTestDatabaseUrl
} from "./guard.js";

const testDatabaseUrl = process.env["TEST_DATABASE_URL"];

assertTestDatabaseUrl(testDatabaseUrl);

const pool = new Pool({
  connectionString: testDatabaseUrl,
  max: 5,
  connectionTimeoutMillis: 10_000
});

let client: PoolClient;
let phoneSequence = 1;

function nextPhone(): string {
  const suffix = String(phoneSequence++).padStart(9, "0");

  return `+2348${suffix}`;
}

function hash(character: string): string {
  return character.repeat(64);
}

async function createUser(): Promise<string> {
  const result = await client.query<{ id: string }>(
    `
      INSERT INTO users (phone)
      VALUES ($1)
      RETURNING id
    `,
    [nextPhone()]
  );

  const row = result.rows[0];

  if (!row) {
    throw new Error("User insert returned no row.");
  }

  return row.id;
}

async function createOtpChallenge(
  phone = nextPhone(),
  codeHash = hash("a"),
  ipHash: string | null = hash("b")
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `
      INSERT INTO otp_challenges (
        phone,
        code_hash,
        ip_hash,
        expires_at
      )
      VALUES (
        $1,
        $2,
        $3,
        now() + INTERVAL '5 minutes'
      )
      RETURNING id
    `,
    [phone, codeHash, ipHash]
  );

  const row = result.rows[0];

  if (!row) {
    throw new Error("OTP challenge insert returned no row.");
  }

  return row.id;
}

async function createSession(
  userId: string,
  tokenHash = hash("c"),
  clientType = "web"
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `
      INSERT INTO sessions (
        user_id,
        token_hash,
        client_type,
        expires_at
      )
      VALUES (
        $1,
        $2,
        $3,
        now() + INTERVAL '30 days'
      )
      RETURNING id
    `,
    [userId, tokenHash, clientType]
  );

  const row = result.rows[0];

  if (!row) {
    throw new Error("Session insert returned no row.");
  }

  return row.id;
}

/**
 * Isolates expected PostgreSQL errors in a savepoint.
 * The outer test transaction remains usable.
 */
async function expectPgFailure(
  operation: () => Promise<unknown>,
  expectedCode: string
): Promise<void> {
  await client.query("SAVEPOINT auth_expected_failure");

  let caught: unknown;

  try {
    await operation();
  } catch (error) {
    caught = error;
  }

  await client.query(
    "ROLLBACK TO SAVEPOINT auth_expected_failure"
  );

  await client.query(
    "RELEASE SAVEPOINT auth_expected_failure"
  );

  expect(caught).toBeDefined();

  const pgError = caught as {
    code?: string;
  };

  expect(pgError.code).toBe(expectedCode);
}

beforeEach(async () => {
  client = await pool.connect();
  await client.query("BEGIN");
});

afterEach(async () => {
  if (client) {
    try {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
});

afterAll(async () => {
  await pool.end();
});

describe("authentication table row level security", () => {
  const expectedTables = [
    "users",
    "wallets",
    "wallet_holds",
    "ledger_entries",
    "otp_challenges",
    "sessions",
    "schema_migrations"
  ];

  it("enables RLS on all seven required tables", async () => {
    const result = await client.query<{
      relname: string;
      relrowsecurity: boolean;
    }>(
      `
        SELECT
          c.relname,
          c.relrowsecurity
        FROM pg_class c
        JOIN pg_namespace n
          ON n.oid = c.relnamespace
        WHERE
          n.nspname = current_schema()
          AND c.relname = ANY($1::text[])
          AND c.relkind = 'r'
      `,
      [expectedTables]
    );

    expect(result.rows).toHaveLength(7);

    for (const tableName of expectedTables) {
      const table = result.rows.find(
        (row) => row.relname === tableName
      );

      expect(table).toBeDefined();
      expect(table?.relrowsecurity).toBe(true);
    }
  });

  it("creates zero RLS policies on the seven tables", async () => {
    const result = await client.query(
      `
        SELECT tablename
        FROM pg_policies
        WHERE
          schemaname = current_schema()
          AND tablename = ANY($1::text[])
      `,
      [expectedTables]
    );

    expect(result.rows).toHaveLength(0);
  });
});

describe("otp_challenges constraints", () => {
  it("accepts a valid challenge with a nullable IP hash", async () => {
    const phone = nextPhone();

    const id = await createOtpChallenge(
      phone,
      hash("a"),
      null
    );

    const result = await client.query<{
      phone: string;
      code_hash: string;
      ip_hash: string | null;
      attempts: number;
      max_attempts: number;
    }>(
      `
        SELECT
          phone,
          code_hash,
          ip_hash,
          attempts,
          max_attempts
        FROM otp_challenges
        WHERE id = $1
      `,
      [id]
    );

    expect(result.rows[0]).toEqual({
      phone,
      code_hash: hash("a"),
      ip_hash: null,
      attempts: 0,
      max_attempts: 5
    });
  });

  it("rejects an invalid phone number", async () => {
    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO otp_challenges (
            phone,
            code_hash,
            expires_at
          )
          VALUES ($1, $2, now() + INTERVAL '5 minutes')
        `,
        ["08012345678", hash("a")]
      ),
      "23514"
    );
  });

  it("rejects a code hash that is not 64 lowercase hex characters", async () => {
    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO otp_challenges (
            phone,
            code_hash,
            expires_at
          )
          VALUES ($1, $2, now() + INTERVAL '5 minutes')
        `,
        [nextPhone(), "not-a-valid-hash"]
      ),
      "23514"
    );
  });

  it("rejects an invalid IP hash", async () => {
    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO otp_challenges (
            phone,
            code_hash,
            ip_hash,
            expires_at
          )
          VALUES ($1, $2, $3, now() + INTERVAL '5 minutes')
        `,
        [nextPhone(), hash("a"), "invalid-ip-hash"]
      ),
      "23514"
    );
  });

  it("rejects expiry before creation", async () => {
    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO otp_challenges (
            phone,
            code_hash,
            created_at,
            expires_at
          )
          VALUES (
            $1,
            $2,
            now(),
            now() - INTERVAL '1 second'
          )
        `,
        [nextPhone(), hash("a")]
      ),
      "23514"
    );
  });

  it("rejects negative attempts", async () => {
    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO otp_challenges (
            phone,
            code_hash,
            expires_at,
            attempts
          )
          VALUES (
            $1,
            $2,
            now() + INTERVAL '5 minutes',
            -1
          )
        `,
        [nextPhone(), hash("a")]
      ),
      "23514"
    );
  });

  it("rejects a non-positive maximum attempt count", async () => {
    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO otp_challenges (
            phone,
            code_hash,
            expires_at,
            max_attempts
          )
          VALUES (
            $1,
            $2,
            now() + INTERVAL '5 minutes',
            0
          )
        `,
        [nextPhone(), hash("a")]
      ),
      "23514"
    );
  });

  it("rejects attempts greater than max_attempts", async () => {
    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO otp_challenges (
            phone,
            code_hash,
            expires_at,
            attempts,
            max_attempts
          )
          VALUES (
            $1,
            $2,
            now() + INTERVAL '5 minutes',
            6,
            5
          )
        `,
        [nextPhone(), hash("a")]
      ),
      "23514"
    );
  });
});

describe("sessions constraints", () => {
  it("accepts a valid web session", async () => {
    const userId = await createUser();
    const id = await createSession(userId);

    const result = await client.query<{
      user_id: string;
      client_type: string;
      token_hash: string;
      revoked_at: Date | null;
    }>(
      `
        SELECT
          user_id,
          client_type,
          token_hash,
          revoked_at
        FROM sessions
        WHERE id = $1
      `,
      [id]
    );

    expect(result.rows[0]).toEqual({
      user_id: userId,
      client_type: "web",
      token_hash: hash("c"),
      revoked_at: null
    });
  });

  it("accepts a valid mobile session", async () => {
    const userId = await createUser();

    const id = await createSession(
      userId,
      hash("d"),
      "mobile"
    );

    const result = await client.query(
      `
        SELECT client_type
        FROM sessions
        WHERE id = $1
      `,
      [id]
    );

    expect(result.rows[0]?.client_type).toBe("mobile");
  });

  it("rejects an invalid token hash", async () => {
    const userId = await createUser();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO sessions (
            user_id,
            token_hash,
            client_type,
            expires_at
          )
          VALUES (
            $1,
            'invalid-token-hash',
            'web',
            now() + INTERVAL '30 days'
          )
        `,
        [userId]
      ),
      "23514"
    );
  });

  it("rejects duplicate token hashes", async () => {
    const userId = await createUser();
    const tokenHash = hash("e");

    await createSession(userId, tokenHash);

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO sessions (
            user_id,
            token_hash,
            client_type,
            expires_at
          )
          VALUES (
            $1,
            $2,
            'mobile',
            now() + INTERVAL '30 days'
          )
        `,
        [userId, tokenHash]
      ),
      "23505"
    );
  });

  it("rejects a session referencing a missing user", async () => {
    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO sessions (
            user_id,
            token_hash,
            client_type,
            expires_at
          )
          VALUES (
            $1,
            $2,
            'web',
            now() + INTERVAL '30 days'
          )
        `,
        [
          "00000000-0000-4000-8000-000000000001",
          hash("f")
        ]
      ),
      "23503"
    );
  });

  it("rejects an unsupported client type", async () => {
    const userId = await createUser();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO sessions (
            user_id,
            token_hash,
            client_type,
            expires_at
          )
          VALUES (
            $1,
            $2,
            'desktop',
            now() + INTERVAL '30 days'
          )
        `,
        [userId, hash("1")]
      ),
      "23514"
    );
  });

  it("rejects expiry before creation", async () => {
    const userId = await createUser();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO sessions (
            user_id,
            token_hash,
            client_type,
            created_at,
            expires_at
          )
          VALUES (
            $1,
            $2,
            'web',
            now(),
            now() - INTERVAL '1 second'
          )
        `,
        [userId, hash("2")]
      ),
      "23514"
    );
  });
});

describe("Drizzle authentication schema mapping", () => {
  it("inserts and reads OTP challenges and sessions", async () => {
    const db: NodePgDatabase<typeof databaseSchema> =
      drizzle({
        client,
        schema: databaseSchema
      });

    const insertedUsers = await db
      .insert(users)
      .values({
        phone: nextPhone()
      })
      .returning();

    const user = insertedUsers[0];

    if (!user) {
      throw new Error("Drizzle user insert failed.");
    }

    const insertedChallenges = await db
      .insert(otpChallenges)
      .values({
        phone: user.phone,
        codeHash: hash("3"),
        ipHash: hash("4"),
        expiresAt: new Date(Date.now() + 300_000)
      })
      .returning();

    const challenge = insertedChallenges[0];

    if (!challenge) {
      throw new Error("Drizzle OTP challenge insert failed.");
    }

    const insertedSessions = await db
      .insert(sessions)
      .values({
        userId: user.id,
        tokenHash: hash("5"),
        clientType: "web",
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      })
      .returning();

    const session = insertedSessions[0];

    if (!session) {
      throw new Error("Drizzle session insert failed.");
    }

    const readChallenges = await db
      .select()
      .from(otpChallenges);

    const readSessions = await db
      .select()
      .from(sessions);

    expect(
      readChallenges.some(
        (item) => item.id === challenge.id
      )
    ).toBe(true);

    expect(
      readSessions.some(
        (item) => item.id === session.id
      )
    ).toBe(true);

    expect(challenge.attempts).toBe(0);
    expect(challenge.maxAttempts).toBe(5);
    expect(session.clientType).toBe("web");
  });
});
