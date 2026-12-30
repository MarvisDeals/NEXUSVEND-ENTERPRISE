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
  it("rejects outcomes outside the exact four-value list", async () => {
    await expect(insertEvent({ outcome: "ignored" })).rejects.toMatchObject({ code: "23514" });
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
});
