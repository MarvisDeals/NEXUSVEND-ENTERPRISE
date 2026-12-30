import { createHash, createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

import { createDb } from "@nexusvend/db";
import { databaseSchema } from "@nexusvend/db/schema";
import { assertTestDatabaseUrl } from "@nexusvend/db/testing/guard";
import {
  createPaystackWebhookService,
  hashPaystackWebhookBody,
  verifyPaystackWebhookSignature
} from "./paystack-webhook.js";

const testDatabaseUrl = process.env["TEST_DATABASE_URL"];
assertTestDatabaseUrl(testDatabaseUrl);

const database = createDb(testDatabaseUrl);
const pool = new Pool({ connectionString: testDatabaseUrl, max: 10, connectionTimeoutMillis: 10_000 });

const webhookSecret = randomBytes(48).toString("hex");
const legacySecret = randomBytes(48).toString("hex");
const nowSeconds = Math.floor(Date.now() / 1000);

function signature(raw: Buffer, secret: string, timestamp = nowSeconds): string {
  const digest = createHmac("sha512", secret)
    .update(Buffer.from(String(timestamp), "utf8"))
    .update(Buffer.from(".", "utf8"))
    .update(raw)
    .digest("hex");
  const keyId = "whk_" + randomUUID().replaceAll("-", "");
  return "t=" + timestamp + ",v1=" + keyId + ":" + digest;
}

function legacySignature(raw: Buffer, secret: string): string {
  return createHmac("sha512", secret).update(raw).digest("hex");
}

function signedInput(payload: unknown, secret = webhookSecret) {
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  return {
    rawBody,
    headers: { "paystack-signature": signature(rawBody, secret) }
  };
}

function makeService(verifyTransaction: (reference: string) => Promise<unknown>, logger = vi.fn()) {
  return {
    service: createPaystackWebhookService({
      db: database.db,
      config: { webhookSecret, legacySecret, nowSeconds: () => nowSeconds },
      verificationClient: { verifyTransaction },
      logger: { info: logger }
    }),
    logger
  };
}

async function createDestination(status = "active"): Promise<{ userId: string; walletId: string; dvaId: string; accountNumber: string; customerCode: string }> {
  const phone = `+2348${String(randomInt(100_000_000, 999_999_999))}`;
  const user = await pool.query<{ id: string }>(
    "INSERT INTO users (phone) VALUES ($1) RETURNING id",
    [phone]
  );
  const userId = user.rows[0]?.id;
  if (!userId) throw new Error("Could not create webhook test user.");

  const wallet = await pool.query<{ id: string }>(
    "INSERT INTO wallets (user_id) VALUES ($1) RETURNING id",
    [userId]
  );
  const walletId = wallet.rows[0]?.id;
  if (!walletId) throw new Error("Could not create webhook test wallet.");

  const accountNumber = String(randomInt(10_000_000, 99_999_999));
  const customerCode = `CUS_${randomUUID().replaceAll("-", "")}`;
  const dva = await pool.query<{ id: string }>(
    `INSERT INTO paystack_virtual_accounts (user_id, customer_code, account_number, status)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [userId, customerCode, accountNumber, status]
  );
  const dvaId = dva.rows[0]?.id;
  if (!dvaId) throw new Error("Could not create webhook test virtual account.");
  return { userId, walletId, dvaId, accountNumber, customerCode };
}

function chargeEvent(reference: string, amount = 2500, accountNumber?: string) {
  return {
    event: "charge.success",
    data: {
      reference,
      amount,
      ...(accountNumber ? { authorization: { receiver_bank_account_number: accountNumber } } : {})
    }
  };
}

function verified(reference: string, destination: { accountNumber: string; customerCode: string }, overrides: Record<string, unknown> = {}) {
  return {
    status: true,
    data: {
      status: "success",
      reference,
      amount: 2500,
      currency: "NGN",
      channel: "dedicated_nuban",
      fees: 100,
      customer: { customer_code: destination.customerCode },
      ...overrides
    }
  };
}

async function countAuditRows(): Promise<number> {
  const result = await pool.query<{ count: string }>("SELECT COUNT(*)::text AS count FROM paystack_webhook_events");
  return Number(result.rows[0]?.count ?? "0");
}

async function readAudit(reference: string) {
  const result = await pool.query<{ outcome: string; fees_kobo: string | null; verified_amount_kobo: string | null }>(
    "SELECT outcome, fees_kobo, verified_amount_kobo FROM paystack_webhook_events WHERE reference = $1",
    [reference]
  );
  return result.rows[0] ?? null;
}

async function readBalance(walletId: string): Promise<number> {
  const result = await pool.query<{ balance: string }>(
    "SELECT balance_kobo::text AS balance FROM wallets WHERE id = $1",
    [walletId]
  );
  return Number(result.rows[0]?.balance ?? "0");
}

async function countReferenceEntries(reference: string): Promise<number> {
  const result = await pool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM ledger_entries WHERE idempotency_key = $1",
    [`paystack:${reference}`]
  );
  return Number(result.rows[0]?.count ?? "0");
}

function errorChainContains(error: unknown, expected: string, seen = new Set<object>()): boolean {
  if (error instanceof Error && error.message.includes(expected)) return true;
  if (typeof error !== "object" || error === null || seen.has(error)) return false;
  seen.add(error);
  const nested = error as { cause?: unknown; originalError?: unknown; driverError?: unknown };
  return errorChainContains(nested.cause, expected, seen) ||
    errorChainContains(nested.originalError, expected, seen) ||
    errorChainContains(nested.driverError, expected, seen);
}

afterAll(async () => {
  await database.close();
  await pool.end();
});

describe("Paystack webhook raw-byte signature verification", () => {
  it("hashes the exact raw bytes without string re-encoding", () => {
    const raw = Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x31, 0x7d, 0x0a]);
    expect(hashPaystackWebhookBody(raw)).toBe(createHash("sha256").update(raw).digest("hex"));
  });

  it("accepts a current timestamp and any valid v1 rotation signature", () => {
    const raw = Buffer.from([0x7b, 0x7d]);
    const rotated = randomBytes(48).toString("hex");
    const first = signature(raw, rotated).split(",")[1];
    const second = signature(raw, webhookSecret).split(",")[1];
    const header = `t=${nowSeconds},${first},${second}`;
    expect(verifyPaystackWebhookSignature(raw, { "paystack-signature": header }, {
      webhookSecret, nowSeconds: () => nowSeconds
    })).toBe(true);
  });

  it("rejects a tampered body, malformed signature length and timestamp outside 300 seconds", () => {
    const raw = Buffer.from("{}", "utf8");
    const valid = signature(raw, webhookSecret);
    expect(verifyPaystackWebhookSignature(Buffer.from("{ }", "utf8"), { "paystack-signature": valid }, {
      webhookSecret, nowSeconds: () => nowSeconds
    })).toBe(false);
    expect(verifyPaystackWebhookSignature(raw, { "paystack-signature": "t=1,v1=abc" }, {
      webhookSecret, nowSeconds: () => nowSeconds
    })).toBe(false);
    expect(verifyPaystackWebhookSignature(raw, { "paystack-signature": signature(raw, webhookSecret, nowSeconds - 301) }, {
      webhookSecret, nowSeconds: () => nowSeconds
    })).toBe(false);
  });

  it("accepts the legacy raw-body HMAC using the injected legacy secret", () => {
    const raw = Buffer.from([0x7b, 0x7d]);
    expect(verifyPaystackWebhookSignature(raw, {
      "x-paystack-signature": legacySignature(raw, legacySecret)
    }, { legacySecret })).toBe(true);
  });
});

describe("Paystack webhook money-in processing", () => {
  it("registers both migration 004 tables in the Drizzle database schema", () => {
    expect(databaseSchema).toHaveProperty("paystackVirtualAccounts");
    expect(databaseSchema).toHaveProperty("paystackWebhookEvents");
  });

  it("acknowledges customer-identification events without an audit row", async () => {
    const logger = vi.fn();
    const verify = vi.fn(async () => null);
    const { service } = makeService(verify, logger);
    const auditRowsBefore = await countAuditRows();
    const input = signedInput({ event: "customeridentification.success", data: { customer_code: "generated_" + randomUUID() } });
    expect(await service.handle(input)).toEqual({ status: 200, outcome: "ignored" });
    expect(verify).not.toHaveBeenCalled();
    expect(logger).toHaveBeenCalledTimes(1);
    expect(logger.mock.calls[0]?.[0]).toBe("event_type=customeridentification.success body_sha256=" + hashPaystackWebhookBody(input.rawBody));
    expect(await countAuditRows()).toBe(auditRowsBefore);
  });

  it("rejects a verification response whose provider status is not successful", async () => {
    const destination = await createDestination();
    const reference = "txn_" + randomUUID();
    const { service } = makeService(async () => ({ status: true, data: { status: "failed", reference } }));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });
    expect(await readAudit(reference)).toMatchObject({ outcome: "needs_review" });
  });

  it("rejects invalid non-positive and non-integer verified amounts without credit", async () => {
    const destination = await createDestination();
    const reference = "txn_" + randomUUID();
    const { service } = makeService(async () => verified(reference, destination, { amount: 0.5 }));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });
    expect(await readBalance(destination.walletId)).toBe(0);
  });

  it("persists exactly the five final outcomes allowed by migration 004", async () => {
    const result = await pool.query<{ definition: string }>(
      "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = $1",
      ["paystack_webhook_events_outcome_check"]
    );
    const outcomes = [...(result.rows[0]?.definition ?? "").matchAll(/'([^']+)'/g)]
      .map((match) => match[1]);
    expect(outcomes).toEqual(["credited", "unmatched", "rejected", "needs_review", "ignored"]);
  });

  it("acknowledges reference-free assignment events without an audit row and logs only event type and body hash", async () => {
    const logger = vi.fn();
    const verify = vi.fn(async () => { throw new Error("must not verify"); });
    const { service } = makeService(verify, logger);
    const auditRowsBefore = await countAuditRows();
    const input = signedInput({ event: "dedicatedaccount.assign.success", data: { customer: { id: randomUUID() } } });
    const result = await service.handle(input);
    expect(result).toEqual({ status: 200, outcome: "ignored" });
    expect(verify).not.toHaveBeenCalled();
    expect(logger).toHaveBeenCalledTimes(1);
    expect(logger.mock.calls[0]?.[0]).toBe(
      `event_type=dedicatedaccount.assign.success body_sha256=${hashPaystackWebhookBody(input.rawBody)}`
    );
    expect(await countAuditRows()).toBe(auditRowsBefore);
  });

  it("acknowledges a signed charge.success with a missing reference without creating an audit row", async () => {
    const logger = vi.fn();
    const { service } = makeService(vi.fn(async () => null), logger);
    const auditRowsBefore = await countAuditRows();
    const input = signedInput({ event: "charge.success", data: { amount: 2500 } });
    expect(await service.handle(input)).toEqual({ status: 200, outcome: "ignored" });
    expect(logger).toHaveBeenCalledTimes(1);
    expect(logger.mock.calls[0]?.[0]).toBe(
      `event_type=charge.success body_sha256=${hashPaystackWebhookBody(input.rawBody)}`
    );
    expect(await countAuditRows()).toBe(auditRowsBefore);
  });

  it("credits only the verified amount, stores safe fees, and records the ledger entry", async () => {
    const destination = await createDestination();
    const reference = `txn_${randomUUID()}`;
    const { service } = makeService(async () => verified(reference, destination));
    const result = await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)));
    expect(result).toEqual({ status: 200, outcome: "credited" });
    expect(await readBalance(destination.walletId)).toBe(2500);
    expect(await countReferenceEntries(reference)).toBe(1);
    expect(await readAudit(reference)).toEqual({
      outcome: "credited", fees_kobo: "100", verified_amount_kobo: "2500"
    });
  });

  it("stores an unsafe fee as NULL and never subtracts fees from the credited amount", async () => {
    const destination = await createDestination();
    const reference = `txn_${randomUUID()}`;
    const { service } = makeService(async () => verified(reference, destination, { fees: Number.MAX_SAFE_INTEGER + 1 }));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "credited" });
    expect(await readBalance(destination.walletId)).toBe(2500);
    expect((await readAudit(reference))?.fees_kobo).toBeNull();
  });

  it("stores a negative provider fee as NULL without changing the gross wallet credit", async () => {
    const destination = await createDestination();
    const reference = `txn_${randomUUID()}`;
    const { service } = makeService(async () => verified(reference, destination, { fees: -1 }));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "credited" });
    expect(await readBalance(destination.walletId)).toBe(2500);
    expect((await readAudit(reference))?.fees_kobo).toBeNull();
  });
  it("returns needs_review without credit when the verification reference differs", async () => {
    const destination = await createDestination();
    const reference = `txn_${randomUUID()}`;
    const { service } = makeService(async () => verified(`other_${randomUUID()}`, destination));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });
    expect(await readBalance(destination.walletId)).toBe(0);
    expect(await countReferenceEntries(reference)).toBe(0);
  });

  it("returns needs_review without credit when webhook and verified amounts differ", async () => {
    const destination = await createDestination();
    const reference = `txn_${randomUUID()}`;
    const { service } = makeService(async () => verified(reference, destination, { amount: 2501 }));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });
    expect(await readBalance(destination.walletId)).toBe(0);
  });

  it("returns needs_review when account number and customer code resolve to different DVAs", async () => {
    const first = await createDestination();
    const second = await createDestination();
    const reference = `txn_${randomUUID()}`;
    const { service } = makeService(async () => verified(reference, {
      accountNumber: first.accountNumber,
      customerCode: second.customerCode
    }));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, first.accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });
    expect(await readBalance(first.walletId)).toBe(0);
    expect(await readBalance(second.walletId)).toBe(0);
  });

  it("records a successful charge with no matching DVA as ignored without crediting any wallet", async () => {
    const destination = await createDestination();
    const reference = `txn_${randomUUID()}`;
    const missing = { accountNumber: String(randomInt(10_000_000, 99_999_999)), customerCode: `CUS_${randomUUID()}` };
    const { service } = makeService(async () => verified(reference, missing));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, missing.accountNumber)))).toEqual({ status: 200, outcome: "ignored" });
    expect(await readAudit(reference)).toMatchObject({ outcome: "ignored" });
    expect(await readBalance(destination.walletId)).toBe(0);
  });

  it("returns 503 when Paystack verification is unavailable so the delivery can be retried", async () => {
    const destination = await createDestination();
    const reference = `txn_${randomUUID()}`;
    const { service } = makeService(async () => { throw new Error("provider unavailable"); });
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)))).toEqual({ status: 503, outcome: "needs_review" });
  });

  it("returns an existing final outcome before making another verification request", async () => {
    const destination = await createDestination();
    const reference = `txn_${randomUUID()}`;
    const verify = vi.fn(async () => verified(reference, destination));
    const { service } = makeService(verify);
    const input = signedInput(chargeEvent(reference, 2500, destination.accountNumber));
    await service.handle(input);
    verify.mockClear();
    const replay = await service.handle(input);
    expect(replay).toMatchObject({ status: 200, outcome: "credited", replayed: true });
    expect(verify).not.toHaveBeenCalled();
    expect(await countReferenceEntries(reference)).toBe(1);
  });

  it("serializes ten parallel deliveries into one audit outcome and one ledger entry", async () => {
    const destination = await createDestination();
    const reference = `txn_${randomUUID()}`;
    const verify = vi.fn(async () => verified(reference, destination));
    const { service } = makeService(verify);
    const input = signedInput(chargeEvent(reference, 2500, destination.accountNumber));
    const results = await Promise.all(Array.from({ length: 10 }, () => service.handle(input)));
    expect(results.every((result) => result.status === 200 && result.outcome === "credited")).toBe(true);
    expect(await countReferenceEntries(reference)).toBe(1);
    expect(await readBalance(destination.walletId)).toBe(2500);
  });

  it("rejects non-NGN and non-dedicated-NUBAN verification results without credit", async () => {
    const destination = await createDestination();
    const currencyReference = `txn_${randomUUID()}`;
    const currencyService = makeService(async () => verified(currencyReference, destination, { currency: "USD" })).service;
    expect(await currencyService.handle(signedInput(chargeEvent(currencyReference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });

    const channelReference = `txn_${randomUUID()}`;
    const channelService = makeService(async () => verified(channelReference, destination, { channel: "card" })).service;
    expect(await channelService.handle(signedInput(chargeEvent(channelReference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });
    expect(await readBalance(destination.walletId)).toBe(0);
  });

  it("returns 401 for an invalid signature and does not call verification", async () => {
    const reference = `txn_${randomUUID()}`;
    const verify = vi.fn(async () => null);
    const { service } = makeService(verify);
    const input = signedInput(chargeEvent(reference));
    input.headers["paystack-signature"] = signature(input.rawBody, randomBytes(48).toString("hex"));
    expect(await service.handle(input)).toEqual({ status: 401, outcome: "unauthenticated" });
    expect(verify).not.toHaveBeenCalled();
  });

  it("records an idempotency_conflict from the ledger as needs_review with no second credit", async () => {
    const destination = await createDestination();
    const otherUser = await pool.query<{ id: string }>("INSERT INTO users (phone) VALUES ($1) RETURNING id", [`+2348${randomInt(100_000_000, 999_999_999)}`]);
    const otherWallet = await pool.query<{ id: string }>("INSERT INTO wallets (user_id) VALUES ($1) RETURNING id", [otherUser.rows[0]?.id]);
    const reference = `txn_${randomUUID()}`;
    await pool.query(`INSERT INTO ledger_entries (wallet_id, type, amount_kobo, balance_after_kobo, held_after_kobo, idempotency_key)
      VALUES ($1, 'credit', 100, 100, 0, $2)`, [otherWallet.rows[0]?.id, `paystack:${reference}`]);
    const { service } = makeService(async () => verified(reference, destination));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });
    expect((await readAudit(reference))?.outcome).toBe("needs_review");
    expect(await readBalance(destination.walletId)).toBe(0);
    expect(await countReferenceEntries(reference)).toBe(1);
  });

  it("records wallet_not_found as needs_review with no credit", async () => {
    const user = await pool.query<{ id: string }>("INSERT INTO users (phone) VALUES ($1) RETURNING id", [`+2348${randomInt(100_000_000, 999_999_999)}`]);
    const accountNumber = String(randomInt(10_000_000, 99_999_999));
    const customerCode = `CUS_${randomUUID()}`;
    await pool.query("INSERT INTO paystack_virtual_accounts (user_id, customer_code, account_number) VALUES ($1, $2, $3)", [user.rows[0]?.id, customerCode, accountNumber]);
    const reference = `txn_${randomUUID()}`;
    const { service } = makeService(async () => verified(reference, { accountNumber, customerCode }));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });
    expect((await readAudit(reference))?.outcome).toBe("needs_review");
    expect(await countReferenceEntries(reference)).toBe(0);
  });

  it("records balance_limit_exceeded as needs_review with no credit", async () => {
    const destination = await createDestination();
    await pool.query("UPDATE wallets SET balance_kobo = 9007199254740991 WHERE id = $1", [destination.walletId]);
    const reference = `txn_${randomUUID()}`;
    const { service } = makeService(async () => verified(reference, destination));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });
    expect((await readAudit(reference))?.outcome).toBe("needs_review");
    expect(await readBalance(destination.walletId)).toBe(9007199254740991);
    expect(await countReferenceEntries(reference)).toBe(0);
  });

  it("matches a DVA by customer code when the account number is absent", async () => {
    const destination = await createDestination();
    const reference = `txn_${randomUUID()}`;
    const { service } = makeService(async () => verified(reference, destination));
    expect(await service.handle(signedInput(chargeEvent(reference)))).toEqual({ status: 200, outcome: "credited" });
    expect(await readBalance(destination.walletId)).toBe(2500);
    expect((await readAudit(reference))?.outcome).toBe("credited");
  });

  it("records needs_review when neither account number nor customer code is present", async () => {
    const reference = `txn_${randomUUID()}`;
    const { service } = makeService(async () => ({
      status: true, data: { status: "success", reference, amount: 2500, currency: "NGN", channel: "dedicated_nuban" }
    }));
    expect(await service.handle(signedInput(chargeEvent(reference)))).toEqual({ status: 200, outcome: "needs_review" });
    expect((await readAudit(reference))?.outcome).toBe("needs_review");
  });

  it("records needs_review for a non-success verify status that matches one of our DVAs, and rejected when it matches none", async () => {
    const destination = await createDestination();
    const matchedReference = `txn_${randomUUID()}`;
    const matched = makeService(async () => ({
      status: true, data: { status: "failed", reference: matchedReference, customer: { customer_code: destination.customerCode } }
    })).service;
    expect(await matched.handle(signedInput(chargeEvent(matchedReference)))).toEqual({ status: 200, outcome: "needs_review" });
    expect((await readAudit(matchedReference))?.outcome).toBe("needs_review");
    const unmatchedReference = `txn_${randomUUID()}`;
    const unmatched = makeService(async () => ({
      status: true, data: { status: "failed", reference: unmatchedReference, customer: { customer_code: `CUS_${randomUUID()}` } }
    })).service;
    expect(await unmatched.handle(signedInput(chargeEvent(unmatchedReference)))).toEqual({ status: 200, outcome: "rejected" });
    expect((await readAudit(unmatchedReference))?.outcome).toBe("rejected");
    expect(await readBalance(destination.walletId)).toBe(0);
  });

  it.each([
    ["wrong channel", { channel: "card" }],
    ["non-NGN currency", { currency: "USD" }],
    ["zero amount", { amount: 0 }],
    ["negative amount", { amount: -1 }],
    ["non-integer amount", { amount: 0.5 }]
  ] as Array<[string, Record<string, unknown>]>)("records needs_review with HTTP 200 and no credit for a matched DVA with %s", async (_case, overrides) => {
    const destination = await createDestination();
    const reference = `txn_${randomUUID()}`;
    const { service } = makeService(async () => verified(reference, destination, overrides));
    const result = await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)));
    expect(result).toEqual({ status: 200, outcome: "needs_review" });
    expect((await readAudit(reference))?.outcome).toBe("needs_review");
    expect(await readBalance(destination.walletId)).toBe(0);
    expect(await countReferenceEntries(reference)).toBe(0);
  });

  it("rolls back the audit row and the ledger credit together when the transaction fails mid-way", async () => {
    const destination = await createDestination();
    const reference = `txn_${randomUUID()}`;
    const functionName = `fail_paystack_audit_${randomUUID().replaceAll("-", "")}`;
    const triggerName = `fail_paystack_audit_trigger_${randomUUID().replaceAll("-", "")}`;
    await pool.query(`CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced audit failure'; END $$`);
    await pool.query(`CREATE TRIGGER ${triggerName} BEFORE UPDATE ON paystack_webhook_events FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);
    try {
      const { service } = makeService(async () => verified(reference, destination));
      let failure: unknown;
      try {
        await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)));
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeDefined();
      expect(errorChainContains(failure, "forced audit failure")).toBe(true);
      expect(await readAudit(reference)).toBeNull();
      expect(await readBalance(destination.walletId)).toBe(0);
      expect(await countReferenceEntries(reference)).toBe(0);
    } finally {
      await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON paystack_webhook_events`);
      await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
    }
  });
  it("records a successful dedicated-NUBAN charge with no DVA match as ignored", async () => {
    const reference = "txn_" + randomUUID();
    const unknownAccount = String(randomInt(10_000_000, 99_999_999));
    const unknownCustomer = "CUS_" + randomUUID().replaceAll("-", "");
    const { service } = makeService(async () => verified(reference, { accountNumber: unknownAccount, customerCode: unknownCustomer }));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, unknownAccount)))).toEqual({ status: 200, outcome: "ignored" });
    expect((await readAudit(reference))?.outcome).toBe("ignored");
  });

  it("keeps a successful non-dedicated-NUBAN charge with no DVA match log-only", async () => {
    const logger = vi.fn();
    const reference = "txn_" + randomUUID();
    const unknownAccount = String(randomInt(10_000_000, 99_999_999));
    const unknownCustomer = "CUS_" + randomUUID().replaceAll("-", "");
    const { service } = makeService(async () => verified(reference, { accountNumber: unknownAccount, customerCode: unknownCustomer }, { channel: "card" }), logger);
    const input = signedInput(chargeEvent(reference, 2500, unknownAccount));
    expect(await service.handle(input)).toEqual({ status: 200, outcome: "ignored" });
    expect(await readAudit(reference)).toBeNull();
    expect(logger).toHaveBeenCalledTimes(1);
    expect(logger.mock.calls[0]?.[0]).toBe("event_type=charge.success body_sha256=" + hashPaystackWebhookBody(input.rawBody));
  });

  it("records a pending DVA match as needs_review without credit", async () => {
    const destination = await createDestination("pending");
    const reference = "txn_" + randomUUID();
    const { service } = makeService(async () => verified(reference, destination));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });
    expect((await readAudit(reference))?.outcome).toBe("needs_review");
    expect(await readBalance(destination.walletId)).toBe(0);
  });

  it("records a failed DVA match as needs_review without credit", async () => {
    const destination = await createDestination("failed");
    const reference = "txn_" + randomUUID();
    const { service } = makeService(async () => verified(reference, destination));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });
    expect((await readAudit(reference))?.outcome).toBe("needs_review");
    expect(await readBalance(destination.walletId)).toBe(0);
  });

  it("records a needs_review DVA match as needs_review without credit", async () => {
    const destination = await createDestination("needs_review");
    const reference = "txn_" + randomUUID();
    const { service } = makeService(async () => verified(reference, destination));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });
    expect((await readAudit(reference))?.outcome).toBe("needs_review");
    expect(await readBalance(destination.walletId)).toBe(0);
  });

  it("records a disabled DVA match as needs_review without credit", async () => {
    const destination = await createDestination("disabled");
    const reference = "txn_" + randomUUID();
    const { service } = makeService(async () => verified(reference, destination));
    expect(await service.handle(signedInput(chargeEvent(reference, 2500, destination.accountNumber)))).toEqual({ status: 200, outcome: "needs_review" });
    expect((await readAudit(reference))?.outcome).toBe("needs_review");
    expect(await readBalance(destination.walletId)).toBe(0);
  });
});
