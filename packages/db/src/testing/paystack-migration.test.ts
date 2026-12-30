import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";
import { runMigrations } from "../migrate.js";
import { assertTestDatabaseUrl } from "./guard.js";

const testDatabaseUrl = process.env["TEST_DATABASE_URL"];
assertTestDatabaseUrl(testDatabaseUrl);

const pool = new Pool({ connectionString: testDatabaseUrl, max: 3, connectionTimeoutMillis: 10_000 });
let client: PoolClient;

async function createUser(): Promise<string> {
  const result = await client.query<{ id: string }>(
    "INSERT INTO users (phone) VALUES ($1) RETURNING id",
    [`+2348${String(Math.floor(Math.random() * 900_000_000) + 100_000_000)}`]
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error("Test user insert returned no id.");
  return id;
}

async function insertEvent(overrides: {
  reference?: string;
  bodySha256?: string;
  fees?: number | null;
  outcome?: string;
} = {}): Promise<void> {
  await client.query(
    `INSERT INTO paystack_webhook_events
      (reference, event_type, body_sha256, fees_kobo, outcome)
     VALUES ($1, 'charge.success', $2, $3, $4)`,
    [overrides.reference ?? `ref_${randomUUID()}`, overrides.bodySha256 ?? "a".repeat(64),
      overrides.fees ?? null, overrides.outcome ?? "needs_review"]
  );
}

beforeEach(async () => {
  await runMigrations(testDatabaseUrl);
  client = await pool.connect();
  await client.query("BEGIN");
});

afterEach(async () => {
  try { await client.query("ROLLBACK"); } finally { client.release(); }
});

afterAll(async () => { await pool.end(); });

describe("Paystack migration 004 database CHECK constraints", () => {
  it("accepts exactly the five migration 004 outcomes and rejects other values", async () => {
    for (const outcome of ["credited", "unmatched", "rejected", "needs_review", "ignored"]) {
      await insertEvent({ outcome });
    }
    await expect(insertEvent({ outcome: "unknown" })).rejects.toMatchObject({ code: "23514" });
  });

  it("rejects body hashes that are not 64 lowercase hexadecimal characters", async () => {
    await expect(insertEvent({ bodySha256: "A".repeat(64) })).rejects.toMatchObject({ code: "23514" });
    await expect(insertEvent({ bodySha256: "not-a-sha256" })).rejects.toMatchObject({ code: "23514" });
  });

  it("rejects negative fees", async () => {
    await expect(insertEvent({ fees: -1 })).rejects.toMatchObject({ code: "23514" });
  });

  it("requires an account number before a virtual account can be active", async () => {
    const userId = await createUser();
    await expect(client.query(
      "INSERT INTO paystack_virtual_accounts (user_id, customer_code, status) VALUES ($1, $2, 'active')",
      [userId, `CUS_${randomUUID()}`]
    )).rejects.toMatchObject({ code: "23514" });
  });

  it("allows a pending virtual account without an account number", async () => {
    const userId = await createUser();
    const result = await client.query(
      "INSERT INTO paystack_virtual_accounts (user_id, customer_code, status) VALUES ($1, $2, 'pending') RETURNING status",
      [userId, `CUS_${randomUUID()}`]
    );
    expect(result.rows[0]?.status).toBe("pending");
  });
  it("keeps the ledger_entries append-only TRUNCATE trigger present and enabled", async () => {
    const result = await client.query<{ trigger_name: string; enabled: string }>(
      `SELECT tgname AS trigger_name, tgenabled AS enabled
       FROM pg_trigger
       WHERE tgrelid = 'ledger_entries'::regclass
         AND tgname = 'ledger_entries_prevent_truncate'
         AND NOT tgisinternal`
    );
    expect(result.rows).toEqual([{ trigger_name: "ledger_entries_prevent_truncate", enabled: "O" }]);
  });

  it("rejects TRUNCATE ledger_entries CASCADE through the append-only trigger", async () => {
    await client.query("SAVEPOINT ledger_truncate_cascade");
    let caught: unknown;
    try {
      await client.query("TRUNCATE TABLE ledger_entries CASCADE");
    } catch (error) {
      caught = error;
    }
    await client.query("ROLLBACK TO SAVEPOINT ledger_truncate_cascade");
    await client.query("RELEASE SAVEPOINT ledger_truncate_cascade");
    expect(caught).toMatchObject({ code: "P0001", message: "ledger_entries is append-only" });
  });

  it("allows the needs_review DVA status while retaining the active-account-number rule", async () => {
    const userId = await createUser();
    const result = await client.query(
      "INSERT INTO paystack_virtual_accounts (user_id, customer_code, status) VALUES ($1, $2, 'needs_review') RETURNING status",
      [userId, "CUS_" + randomUUID()]
    );
    expect(result.rows[0]?.status).toBe("needs_review");
  });
});
