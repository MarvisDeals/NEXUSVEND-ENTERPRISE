import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it
} from "vitest";

import {
  Pool,
  type PoolClient
} from "pg";

import {
  assertTestDatabaseUrl
} from "./guard.js";

const testDatabaseUrl = process.env["TEST_DATABASE_URL"];

assertTestDatabaseUrl(testDatabaseUrl);

const pool = new Pool({
  connectionString: testDatabaseUrl,
  max: 2,
  connectionTimeoutMillis: 10_000
});

let client: PoolClient;

let keySequence = 1;

function nextKey(prefix: string): string {
  return `${prefix}-${keySequence++}-${randomUUID()}`;
}

function nextPhone(): string {
  const suffix = (
    BigInt(`0x${randomUUID().replaceAll("-", "").slice(0, 12)}`) %
    1_000_000_000n
  ).toString().padStart(9, "0");

  return `+2348${suffix}`;
}

async function createWallet(
  balance = 1_000,
  held = 0
): Promise<string> {
  const user = await client.query<{ id: string }>(
    "INSERT INTO users (phone) VALUES ($1) RETURNING id",
    [nextPhone()]
  );

  const userId = user.rows[0]?.id;

  if (!userId) {
    throw new Error("User insert returned no row.");
  }

  const wallet = await client.query<{ id: string }>(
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

  const walletId = wallet.rows[0]?.id;

  if (!walletId) {
    throw new Error("Wallet insert returned no row.");
  }

  return walletId;
}

async function createHold(
  walletId: string,
  amount = 100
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
    [walletId, amount, nextKey("hold")]
  );

  const holdId = result.rows[0]?.id;

  if (!holdId) {
    throw new Error("Hold insert returned no row.");
  }

  return holdId;
}

async function createLedgerEntry(args: {
  walletId: string;
  type: "credit" | "debit" | "hold" | "capture" | "release";
  amount?: number;
  balanceAfter?: number;
  heldAfter?: number;
  holdId?: string | null;
}): Promise<{ id: string; seq: string }> {
  const result = await client.query<{ id: string; seq: string }>(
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
      RETURNING id, seq::text
    `,
    [
      args.walletId,
      args.type,
      args.amount ?? 100,
      args.balanceAfter ?? 1_000,
      args.heldAfter ?? 0,
      args.holdId ?? null,
      nextKey("ledger")
    ]
  );

  const row = result.rows[0];

  if (!row) {
    throw new Error("Ledger insert returned no row.");
  }

  return row;
}

async function expectPgFailure(
  operation: () => Promise<unknown>,
  expectedCode?: string
): Promise<{ code?: string; message?: string }> {
  await client.query("SAVEPOINT expected_failure");

  let caught: unknown;

  try {
    await operation();
  } catch (error) {
    caught = error;
  }

  await client.query("ROLLBACK TO SAVEPOINT expected_failure");
  await client.query("RELEASE SAVEPOINT expected_failure");

  expect(caught).toBeDefined();

  const pgError = caught as {
    code?: string;
    message?: string;
  };

  if (expectedCode) {
    expect(pgError.code).toBe(expectedCode);
  }

  return pgError;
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

describe("migration registration", () => {
  it("records migration 003 after the database test setup applies it", async () => {
    const result = await client.query<{ name: string }>(
      "SELECT name FROM schema_migrations WHERE name = $1",
      ["003_ledger_hardening.sql"]
    );

    expect(result.rowCount).toBe(1);
  });
});

describe("ledger sequence", () => {
  it("generates increasing sequence values for entries in one wallet", async () => {
    const walletId = await createWallet();

    const first = await createLedgerEntry({
      walletId,
      type: "credit",
      amount: 100,
      balanceAfter: 1_100
    });

    const second = await createLedgerEntry({
      walletId,
      type: "debit",
      amount: 50,
      balanceAfter: 1_050
    });

    expect(BigInt(second.seq)).toBeGreaterThan(BigInt(first.seq));

    const result = await client.query<{ seq: string }>(
      `
        SELECT seq::text
        FROM ledger_entries
        WHERE wallet_id = $1
        ORDER BY seq ASC
      `,
      [walletId]
    );

    expect(result.rows.map((row) => row.seq)).toEqual([
      first.seq,
      second.seq
    ]);
  });
});

describe("ledger hold-entry uniqueness", () => {
  it("allows only one hold ledger entry per hold", async () => {
    const walletId = await createWallet();
    const holdId = await createHold(walletId);

    await createLedgerEntry({
      walletId,
      type: "hold",
      holdId,
      heldAfter: 100
    });

    await expectPgFailure(
      () => createLedgerEntry({
        walletId,
        type: "hold",
        holdId,
        heldAfter: 100
      }),
      "23505"
    );
  });

  it("allows only one resolution entry per hold", async () => {
    const walletId = await createWallet();
    const holdId = await createHold(walletId);

    await createLedgerEntry({
      walletId,
      type: "hold",
      holdId,
      heldAfter: 100
    });

    await createLedgerEntry({
      walletId,
      type: "capture",
      holdId,
      heldAfter: 0
    });

    await expectPgFailure(
      () => createLedgerEntry({
        walletId,
        type: "release",
        holdId,
        heldAfter: 0
      }),
      "23505"
    );
  });

  it("rejects a second capture resolution for the same hold", async () => {
    const walletId = await createWallet();
    const holdId = await createHold(walletId);

    await createLedgerEntry({
      walletId,
      type: "hold",
      holdId,
      heldAfter: 100
    });

    await createLedgerEntry({
      walletId,
      type: "capture",
      holdId,
      heldAfter: 0
    });

    await expectPgFailure(
      () => createLedgerEntry({
        walletId,
        type: "capture",
        holdId,
        heldAfter: 0
      }),
      "23505"
    );
  });

  it("rejects a second release resolution for the same hold", async () => {
    const walletId = await createWallet();
    const holdId = await createHold(walletId);

    await createLedgerEntry({
      walletId,
      type: "hold",
      holdId,
      heldAfter: 100
    });

    await createLedgerEntry({
      walletId,
      type: "release",
      holdId,
      heldAfter: 0
    });

    await expectPgFailure(
      () => createLedgerEntry({
        walletId,
        type: "release",
        holdId,
        heldAfter: 0
      }),
      "23505"
    );
  });
});

describe("wallet hold immutability", () => {
  it("rejects changes to wallet_id", async () => {
    const walletId = await createWallet();
    const otherWalletId = await createWallet();
    const holdId = await createHold(walletId);

    await expectPgFailure(
      () => client.query(
        "UPDATE wallet_holds SET wallet_id = $1 WHERE id = $2",
        [otherWalletId, holdId]
      ),
      "P0001"
    );
  });

  it("rejects changes to amount_kobo", async () => {
    const walletId = await createWallet();
    const holdId = await createHold(walletId);

    await expectPgFailure(
      () => client.query(
        "UPDATE wallet_holds SET amount_kobo = 200 WHERE id = $1",
        [holdId]
      ),
      "P0001"
    );
  });

  it("rejects changes to idempotency_key", async () => {
    const walletId = await createWallet();
    const holdId = await createHold(walletId);

    await expectPgFailure(
      () => client.query(
        "UPDATE wallet_holds SET idempotency_key = $1 WHERE id = $2",
        [nextKey("changed"), holdId]
      ),
      "P0001"
    );
  });

  it("rejects changes to created_at", async () => {
    const walletId = await createWallet();
    const holdId = await createHold(walletId);

    await expectPgFailure(
      () => client.query(
        "UPDATE wallet_holds SET created_at = created_at - interval '1 second' WHERE id = $1",
        [holdId]
      ),
      "P0001"
    );
  });

  it("allows an active hold to transition to captured", async () => {
    const walletId = await createWallet();
    const holdId = await createHold(walletId);

    const result = await client.query(
      `
        UPDATE wallet_holds
        SET
          status = 'captured',
          resolved_at = now()
        WHERE id = $1
        RETURNING status, resolved_at
      `,
      [holdId]
    );

    expect(result.rows[0]?.status).toBe("captured");
    expect(result.rows[0]?.resolved_at).toBeInstanceOf(Date);
  });

  it("allows an active hold to transition to released", async () => {
    const walletId = await createWallet();
    const holdId = await createHold(walletId);

    const result = await client.query(
      `
        UPDATE wallet_holds
        SET
          status = 'released',
          resolved_at = now()
        WHERE id = $1
        RETURNING status, resolved_at
      `,
      [holdId]
    );

    expect(result.rows[0]?.status).toBe("released");
    expect(result.rows[0]?.resolved_at).toBeInstanceOf(Date);
  });

  it("rejects an active-to-active update", async () => {
    const walletId = await createWallet();
    const holdId = await createHold(walletId);

    await expectPgFailure(
      () => client.query(
        "UPDATE wallet_holds SET status = 'active' WHERE id = $1",
        [holdId]
      ),
      "P0001"
    );
  });

  it("rejects captured-to-active and captured-to-released transitions", async () => {
    const walletId = await createWallet();
    const capturedHoldId = await createHold(walletId);
    const otherCapturedHoldId = await createHold(walletId);

    await client.query(
      `
        UPDATE wallet_holds
        SET status = 'captured', resolved_at = now()
        WHERE id = ANY($1::uuid[])
      `,
      [[capturedHoldId, otherCapturedHoldId]]
    );

    await expectPgFailure(
      () => client.query(
        `
          UPDATE wallet_holds
          SET status = 'active', resolved_at = NULL
          WHERE id = $1
        `,
        [capturedHoldId]
      ),
      "P0001"
    );

    await expectPgFailure(
      () => client.query(
        `
          UPDATE wallet_holds
          SET status = 'released'
          WHERE id = $1
        `,
        [otherCapturedHoldId]
      ),
      "P0001"
    );
  });

  it("rejects deletion of a hold", async () => {
    const walletId = await createWallet();
    const holdId = await createHold(walletId);

    await expectPgFailure(
      () => client.query(
        "DELETE FROM wallet_holds WHERE id = $1",
        [holdId]
      ),
      "P0001"
    );
  });

  it("rejects truncation and installs the dedicated truncate trigger", async () => {
    const walletId = await createWallet();
    await createHold(walletId);

    const result = await expectPgFailure(
      () => client.query("TRUNCATE wallet_holds"),
    );

    expect(["P0001", "0A000"]).toContain(result.code);

    const trigger = await client.query<{ trigger_name: string }>(
      `
        SELECT tgname AS trigger_name
        FROM pg_trigger
        WHERE
          tgrelid = 'wallet_holds'::regclass
          AND tgname = 'wallet_holds_prevent_truncate'
          AND NOT tgisinternal
      `
    );

    expect(trigger.rows).toHaveLength(1);
  });
});

describe("populated-database migration safety", () => {
  it("adds the identity sequence to existing rows without disabling append-only protection", async () => {
    await client.query("CREATE SCHEMA ledger_migration_fixture");
    await client.query(
      "SET LOCAL search_path TO ledger_migration_fixture, public"
    );

    const initialMigration = await readFile(
      new URL("../../migrations/001_initial.sql", import.meta.url),
      "utf8"
    );

    const authMigration = await readFile(
      new URL("../../migrations/002_auth.sql", import.meta.url),
      "utf8"
    );

    const hardeningMigration = await readFile(
      new URL("../../migrations/003_ledger_hardening.sql", import.meta.url),
      "utf8"
    );

    // Build an isolated pre-hardening schema, then seed existing
    // rows before applying migration 003 with append-only triggers
    // already installed by migration 001.
    await client.query(initialMigration);
    await client.query(authMigration);

    const user = await client.query<{ id: string }>(
      "INSERT INTO users (phone) VALUES ($1) RETURNING id",
      ["+2348012345678"]
    );

    const userId = user.rows[0]?.id;

    if (!userId) {
      throw new Error("Fixture user insert returned no row.");
    }

    const wallet = await client.query<{ id: string }>(
      `
        INSERT INTO wallets (
          user_id,
          balance_kobo,
          held_kobo
        )
        VALUES ($1, 1000, 100)
        RETURNING id
      `,
      [userId]
    );

    const walletId = wallet.rows[0]?.id;

    if (!walletId) {
      throw new Error("Fixture wallet insert returned no row.");
    }

    const hold = await client.query<{ id: string }>(
      `
        INSERT INTO wallet_holds (
          wallet_id,
          amount_kobo,
          idempotency_key
        )
        VALUES ($1, 100, 'fixture-hold')
        RETURNING id
      `,
      [walletId]
    );

    const holdId = hold.rows[0]?.id;

    if (!holdId) {
      throw new Error("Fixture hold insert returned no row.");
    }

    await client.query(
      `
        INSERT INTO ledger_entries (
          wallet_id,
          type,
          amount_kobo,
          balance_after_kobo,
          held_after_kobo,
          idempotency_key
        )
        VALUES ($1, 'credit', 1000, 1000, 0, 'fixture-credit')
      `,
      [walletId]
    );

    await client.query(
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
        VALUES ($1, 'hold', 100, 1_000, 100, $2, 'fixture-hold-entry')
      `,
      [walletId, holdId]
    );

    await client.query(hardeningMigration);

    const existingEntries = await client.query<{ seq: string }>(
      `
        SELECT seq::text
        FROM ledger_entries
        WHERE wallet_id = $1
        ORDER BY seq ASC
      `,
      [walletId]
    );

    expect(existingEntries.rows).toHaveLength(2);
    expect(existingEntries.rows.every((row) => row.seq !== null)).toBe(true);

    const oldMaxSequence = BigInt(
      existingEntries.rows[existingEntries.rows.length - 1]?.seq ?? "0"
    );

    const newEntry = await client.query<{ seq: string }>(
      `
        INSERT INTO ledger_entries (
          wallet_id,
          type,
          amount_kobo,
          balance_after_kobo,
          held_after_kobo,
          idempotency_key
        )
        VALUES ($1, 'credit', 1, 1001, 100, 'fixture-after-migration')
        RETURNING seq::text
      `,
      [walletId]
    );

    const newSequence = newEntry.rows[0]?.seq;

    expect(newSequence).toBeDefined();
    expect(BigInt(newSequence ?? "0")).toBeGreaterThan(oldMaxSequence);

    await expectPgFailure(
      () => client.query(
        "UPDATE ledger_entries SET amount_kobo = 999 WHERE idempotency_key = 'fixture-credit'"
      ),
      "P0001"
    );
  });
});
