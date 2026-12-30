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
  eq
} from "drizzle-orm";

import {
  Pool,
  type PoolClient
} from "pg";

import {
  runMigrations
} from "../migrate.js";

import {
  databaseSchema,
  ledgerEntries,
  users,
  wallets,
  walletHolds
} from "../schema.js";

import {
  assertTestDatabaseUrl
} from "./guard.js";

const testDatabaseUrl =
  process.env["TEST_DATABASE_URL"];

// This executes before constructing the Pool.
assertTestDatabaseUrl(testDatabaseUrl);

const pool = new Pool({
  connectionString: testDatabaseUrl,
  max: 5,
  connectionTimeoutMillis: 10_000
});

let client: PoolClient;

let phoneSequence = 1;
let keySequence = 1;

function nextPhone(): string {
  const suffix = String(phoneSequence++).padStart(9, "0");

  return `+2348${suffix}`;
}

function nextKey(prefix: string): string {
  return `${prefix}-${keySequence++}`;
}

async function createUser(
  phone = nextPhone()
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `
      INSERT INTO users (phone)
      VALUES ($1)
      RETURNING id
    `,
    [phone]
  );

  const row = result.rows[0];

  if (!row) {
    throw new Error("User insert returned no row.");
  }

  return row.id;
}

async function createWallet(
  userId: string,
  balance = 0,
  held = 0
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `
      INSERT INTO wallets (
        user_id,
        balance_kobo,
        held_kobo
      )
      VALUES ($1, $2, $3)
      RETURNING id
    `,
    [userId, balance, held]
  );

  const row = result.rows[0];

  if (!row) {
    throw new Error("Wallet insert returned no row.");
  }

  return row.id;
}

async function createHold(
  walletId: string,
  amount = 100,
  key = nextKey("hold")
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `
      INSERT INTO wallet_holds (
        wallet_id,
        amount_kobo,
        idempotency_key
      )
      VALUES ($1, $2, $3)
      RETURNING id
    `,
    [walletId, amount, key]
  );

  const row = result.rows[0];

  if (!row) {
    throw new Error("Hold insert returned no row.");
  }

  return row.id;
}

async function createLedgerEntry(
  walletId: string,
  type: string,
  amount: number,
  balanceAfter: number,
  heldAfter: number,
  holdId: string | null = null,
  key = nextKey("ledger")
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `
      INSERT INTO ledger_entries (
        wallet_id,
        type,
        amount_kobo,
        balance_after_kobo,
        held_after_kobo,
        hold_id,
        idempotency_key
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING id
    `,
    [
      walletId,
      type,
      amount,
      balanceAfter,
      heldAfter,
      holdId,
      key
    ]
  );

  const row = result.rows[0];

  if (!row) {
    throw new Error("Ledger insert returned no row.");
  }

  return row.id;
}

/**
 * Expected SQL failures are isolated with a SAVEPOINT.
 * The outer test transaction remains usable.
 */
async function expectPgFailure(
  operation: () => Promise<unknown>,
  expectedCode: string,
  expectedMessage?: string
): Promise<void> {
  await client.query("SAVEPOINT expected_failure");

  let caught: unknown;

  try {
    await operation();
  } catch (error) {
    caught = error;
  }

  await client.query(
    "ROLLBACK TO SAVEPOINT expected_failure"
  );

  await client.query(
    "RELEASE SAVEPOINT expected_failure"
  );

  expect(caught).toBeDefined();

  const pgError = caught as {
    code?: string;
    message?: string;
  };

  expect(pgError.code).toBe(expectedCode);

  if (expectedMessage) {
    expect(pgError.message).toContain(expectedMessage);
  }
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

describe("database migrations", () => {
  it("applies migrations idempotently", async () => {
    const result = await runMigrations(
      testDatabaseUrl
    );

    expect(result.applied).toEqual([]);
  });

  it("records the initial migration", async () => {
    const result = await client.query(
      `
        SELECT name
        FROM schema_migrations
        WHERE name = $1
      `,
      ["001_initial.sql"]
    );

    expect(result.rowCount).toBe(1);
  });
});

describe("row level security", () => {
  const expectedTables = [
    "users",
    "wallets",
    "wallet_holds",
    "ledger_entries",
    "schema_migrations"
  ];

  it("enables RLS on all required tables", async () => {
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

    expect(result.rows).toHaveLength(5);

    for (const tableName of expectedTables) {
      const table = result.rows.find(
        (row) => row.relname === tableName
      );

      expect(table).toBeDefined();
      expect(table?.relrowsecurity).toBe(true);
    }
  });

  it("creates zero RLS policies", async () => {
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

describe("users constraints", () => {
  it("accepts a valid E.164 phone number", async () => {
    const result = await client.query(
      `
        INSERT INTO users (phone)
        VALUES ($1)
        RETURNING phone
      `,
      ["+2348012345678"]
    );

    expect(result.rows[0]?.phone).toBe(
      "+2348012345678"
    );
  });

  it("rejects invalid phone formats", async () => {
    const invalidPhones = [
      "08012345678",
      "+123",
      "' OR 1=1 --",
      "+0123456789",
      "2348012345678"
    ];

    for (const phone of invalidPhones) {
      await expectPgFailure(
        () => client.query(
          "INSERT INTO users (phone) VALUES ($1)",
          [phone]
        ),
        "23514"
      );
    }
  });

  it("rejects duplicate phone numbers", async () => {
    const phone = "+2348012345678";

    await client.query(
      "INSERT INTO users (phone) VALUES ($1)",
      [phone]
    );

    await expectPgFailure(
      () => client.query(
        "INSERT INTO users (phone) VALUES ($1)",
        [phone]
      ),
      "23505"
    );
  });
});

describe("wallet constraints", () => {
  it("defaults balance and held amounts to zero", async () => {
    const userId = await createUser();

    const result = await client.query(
      `
        INSERT INTO wallets (user_id)
        VALUES ($1)
        RETURNING balance_kobo, held_kobo, currency
      `,
      [userId]
    );

    expect(result.rows[0]).toEqual({
      balance_kobo: "0",
      held_kobo: "0",
      currency: "NGN"
    });
  });

  it("rejects a negative balance", async () => {
    const userId = await createUser();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO wallets (user_id, balance_kobo)
          VALUES ($1, -1)
        `,
        [userId]
      ),
      "23514"
    );
  });

  it("accepts the maximum safe integer balance", async () => {
    const userId = await createUser();

    const result = await client.query(
      `
        INSERT INTO wallets (user_id, balance_kobo)
        VALUES ($1, 9007199254740991)
        RETURNING balance_kobo
      `,
      [userId]
    );

    expect(result.rows[0]?.balance_kobo).toBe(
      "9007199254740991"
    );
  });

  it("rejects a balance above the maximum safe integer", async () => {
    const userId = await createUser();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO wallets (user_id, balance_kobo)
          VALUES ($1, 9007199254740992)
        `,
        [userId]
      ),
      "23514"
    );
  });

  it("rejects held funds greater than total balance", async () => {
    const userId = await createUser();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO wallets (
            user_id,
            balance_kobo,
            held_kobo
          )
          VALUES ($1, 100, 101)
        `,
        [userId]
      ),
      "23514"
    );
  });

  it("rejects negative held funds", async () => {
    const userId = await createUser();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO wallets (
            user_id,
            balance_kobo,
            held_kobo
          )
          VALUES ($1, 100, -1)
        `,
        [userId]
      ),
      "23514"
    );
  });
});

describe("wallet_holds constraints", () => {
  it("rejects zero hold amounts", async () => {
    const walletId = await createWallet(
      await createUser()
    );

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO wallet_holds (
            wallet_id,
            amount_kobo,
            idempotency_key
          )
          VALUES ($1, 0, $2)
        `,
        [walletId, nextKey("zero")]
      ),
      "23514"
    );
  });

  it("rejects invalid hold statuses", async () => {
    const walletId = await createWallet(
      await createUser()
    );

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO wallet_holds (
            wallet_id,
            amount_kobo,
            status,
            idempotency_key
          )
          VALUES ($1, 100, 'pending', $2)
        `,
        [walletId, nextKey("status")]
      ),
      "23514"
    );
  });

  it("rejects active holds with resolved_at set", async () => {
    const walletId = await createWallet(
      await createUser()
    );

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO wallet_holds (
            wallet_id,
            amount_kobo,
            status,
            idempotency_key,
            resolved_at
          )
          VALUES ($1, 100, 'active', $2, now())
        `,
        [walletId, nextKey("active")]
      ),
      "23514"
    );
  });

  it("rejects captured holds without resolved_at", async () => {
    const walletId = await createWallet(
      await createUser()
    );

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO wallet_holds (
            wallet_id,
            amount_kobo,
            status,
            idempotency_key
          )
          VALUES ($1, 100, 'captured', $2)
        `,
        [walletId, nextKey("captured")]
      ),
      "23514"
    );
  });

  it("rejects duplicate idempotency keys", async () => {
    const walletId = await createWallet(
      await createUser()
    );

    const key = nextKey("duplicate-hold");

    await createHold(walletId, 100, key);

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO wallet_holds (
            wallet_id,
            amount_kobo,
            idempotency_key
          )
          VALUES ($1, 100, $2)
        `,
        [walletId, key]
      ),
      "23505"
    );
  });

  it("rejects a nonexistent wallet reference", async () => {
    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO wallet_holds (
            wallet_id,
            amount_kobo,
            idempotency_key
          )
          VALUES ($1, 100, $2)
        `,
        [
          "00000000-0000-4000-8000-000000000001",
          nextKey("missing-wallet")
        ]
      ),
      "23503"
    );
  });
});

describe("ledger_entries constraints", () => {
  async function setupWallet(): Promise<string> {
    return createWallet(await createUser(), 1000, 0);
  }

  it("rejects zero ledger amounts", async () => {
    const walletId = await setupWallet();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO ledger_entries (
            wallet_id, type, amount_kobo,
            balance_after_kobo, held_after_kobo,
            idempotency_key
          )
          VALUES ($1, 'credit', 0, 1000, 0, $2)
        `,
        [walletId, nextKey("zero-ledger")]
      ),
      "23514"
    );
  });

  it("rejects negative ledger amounts", async () => {
    const walletId = await setupWallet();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO ledger_entries (
            wallet_id, type, amount_kobo,
            balance_after_kobo, held_after_kobo,
            idempotency_key
          )
          VALUES ($1, 'credit', -1, 1000, 0, $2)
        `,
        [walletId, nextKey("negative-ledger")]
      ),
      "23514"
    );
  });

  it("rejects amounts above the safe integer maximum", async () => {
    const walletId = await setupWallet();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO ledger_entries (
            wallet_id, type, amount_kobo,
            balance_after_kobo, held_after_kobo,
            idempotency_key
          )
          VALUES (
            $1, 'credit', 9007199254740992,
            1000, 0, $2
          )
        `,
        [walletId, nextKey("overflow-ledger")]
      ),
      "23514"
    );
  });

  it("rejects invalid ledger types", async () => {
    const walletId = await setupWallet();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO ledger_entries (
            wallet_id, type, amount_kobo,
            balance_after_kobo, held_after_kobo,
            idempotency_key
          )
          VALUES ($1, 'refund', 100, 1000, 0, $2)
        `,
        [walletId, nextKey("invalid-type")]
      ),
      "23514"
    );
  });

  it("rejects negative balance snapshots", async () => {
    const walletId = await setupWallet();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO ledger_entries (
            wallet_id, type, amount_kobo,
            balance_after_kobo, held_after_kobo,
            idempotency_key
          )
          VALUES ($1, 'credit', 100, -1, 0, $2)
        `,
        [walletId, nextKey("negative-balance")]
      ),
      "23514"
    );
  });

  it("rejects held snapshots greater than balance snapshots", async () => {
    const walletId = await setupWallet();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO ledger_entries (
            wallet_id, type, amount_kobo,
            balance_after_kobo, held_after_kobo,
            idempotency_key
          )
          VALUES ($1, 'credit', 100, 100, 101, $2)
        `,
        [walletId, nextKey("held-over-balance")]
      ),
      "23514"
    );
  });

  it.each(["hold", "capture", "release"])(
    "requires hold_id for %s entries",
    async (type) => {
      const walletId = await setupWallet();

      await expectPgFailure(
        () => client.query(
          `
            INSERT INTO ledger_entries (
              wallet_id, type, amount_kobo,
              balance_after_kobo, held_after_kobo,
              idempotency_key
            )
            VALUES ($1, $2, 100, 1000, 0, $3)
          `,
          [walletId, type, nextKey("missing-hold")]
        ),
        "23514"
      );
    }
  );

  it.each(["credit", "debit"])(
    "rejects hold_id on %s entries",
    async (type) => {
      const walletId = await setupWallet();
      const holdId = await createHold(walletId);

      await expectPgFailure(
        () => client.query(
          `
            INSERT INTO ledger_entries (
              wallet_id, type, amount_kobo,
              balance_after_kobo, held_after_kobo,
              hold_id, idempotency_key
            )
            VALUES ($1, $2, 100, 1000, 0, $3, $4)
          `,
          [
            walletId,
            type,
            holdId,
            nextKey("unexpected-hold")
          ]
        ),
        "23514"
      );
    }
  );

  it("rejects duplicate ledger idempotency keys", async () => {
    const walletId = await setupWallet();
    const key = nextKey("duplicate-ledger");

    await createLedgerEntry(
      walletId,
      "credit",
      100,
      1000,
      0,
      null,
      key
    );

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO ledger_entries (
            wallet_id, type, amount_kobo,
            balance_after_kobo, held_after_kobo,
            idempotency_key
          )
          VALUES ($1, 'credit', 100, 1000, 0, $2)
        `,
        [walletId, key]
      ),
      "23505"
    );
  });

  it("rejects nonexistent hold references", async () => {
    const walletId = await setupWallet();

    await expectPgFailure(
      () => client.query(
        `
          INSERT INTO ledger_entries (
            wallet_id, type, amount_kobo,
            balance_after_kobo, held_after_kobo,
            hold_id, idempotency_key
          )
          VALUES (
            $1, 'hold', 100, 1000, 100,
            $2, $3
          )
        `,
        [
          walletId,
          "00000000-0000-4000-8000-000000000001",
          nextKey("missing-hold-reference")
        ]
      ),
      "23503"
    );
  });

  it("accepts valid credit, hold, capture and release entries", async () => {
    const walletId = await setupWallet();

    const captureHold = await createHold(walletId, 400);
    const releaseHold = await createHold(walletId, 300);

    const credit = await createLedgerEntry(
      walletId,
      "credit",
      1000,
      1000,
      0
    );

    const hold = await createLedgerEntry(
      walletId,
      "hold",
      400,
      1000,
      400,
      captureHold
    );

    const capture = await createLedgerEntry(
      walletId,
      "capture",
      400,
      600,
      0,
      captureHold
    );

    const release = await createLedgerEntry(
      walletId,
      "release",
      300,
      600,
      0,
      releaseHold
    );

    expect(credit).toBeDefined();
    expect(hold).toBeDefined();
    expect(capture).toBeDefined();
    expect(release).toBeDefined();

    const result = await client.query(
      `
        SELECT type
        FROM ledger_entries
        WHERE wallet_id = $1
        ORDER BY created_at, id
      `,
      [walletId]
    );

    expect(result.rows).toHaveLength(4);
  });
});

describe("ledger append-only enforcement", () => {
  it("blocks UPDATE, DELETE and TRUNCATE", async () => {
    const walletId = await createWallet(
      await createUser(),
      1000
    );

    const ledgerId = await createLedgerEntry(
      walletId,
      "credit",
      100,
      1000,
      0
    );

    await expectPgFailure(
      () => client.query(
        `
          UPDATE ledger_entries
          SET amount_kobo = 200
          WHERE id = $1
        `,
        [ledgerId]
      ),
      "P0001",
      "ledger_entries is append-only"
    );

    await expectPgFailure(
      () => client.query(
        `
          DELETE FROM ledger_entries
          WHERE id = $1
        `,
        [ledgerId]
      ),
      "P0001",
      "ledger_entries is append-only"
    );

    await expectPgFailure(
      () => client.query(
        "TRUNCATE TABLE ledger_entries"
      ),
      "0A000",
      "cannot truncate a table referenced in a foreign key constraint"
    );
  });
});

describe("Drizzle mapping smoke test", () => {
  it("inserts and reads all four domain tables using the same transaction client", async () => {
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

    const insertedWallets = await db
      .insert(wallets)
      .values({
        userId: user.id
      })
      .returning();

    const wallet = insertedWallets[0];

    if (!wallet) {
      throw new Error("Drizzle wallet insert failed.");
    }

    const insertedHolds = await db
      .insert(walletHolds)
      .values({
        walletId: wallet.id,
        amountKobo: 500,
        idempotencyKey: nextKey("drizzle-hold")
      })
      .returning();

    const hold = insertedHolds[0];

    if (!hold) {
      throw new Error("Drizzle hold insert failed.");
    }

    const insertedLedger = await db
      .insert(ledgerEntries)
      .values({
        walletId: wallet.id,
        type: "hold",
        amountKobo: 500,
        balanceAfterKobo: 1000,
        heldAfterKobo: 500,
        holdId: hold.id,
        idempotencyKey: nextKey("drizzle-ledger")
      })
      .returning();

    const ledger = insertedLedger[0];

    if (!ledger) {
      throw new Error("Drizzle ledger insert failed.");
    }

    const readUsers = await db
      .select()
      .from(users)
      .where(eq(users.id, user.id));

    const readWallets = await db
      .select()
      .from(wallets)
      .where(eq(wallets.id, wallet.id));

    const readHolds = await db
      .select()
      .from(walletHolds)
      .where(eq(walletHolds.id, hold.id));

    const readLedger = await db
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.id, ledger.id));

    expect(readUsers[0]?.phone).toBe(user.phone);

    expect(readWallets[0]?.balanceKobo).toBe(0);
    expect(typeof readWallets[0]?.balanceKobo).toBe("number");

    expect(readHolds[0]?.amountKobo).toBe(500);
    expect(typeof readHolds[0]?.amountKobo).toBe("number");

    expect(readLedger[0]?.amountKobo).toBe(500);
    expect(readLedger[0]?.heldAfterKobo).toBe(500);
    expect(typeof readLedger[0]?.amountKobo).toBe("number");

    expect(readLedger[0]?.holdId).toBe(hold.id);
  });
});
