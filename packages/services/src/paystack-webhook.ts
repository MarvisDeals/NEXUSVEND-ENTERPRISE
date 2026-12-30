import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Kobo } from "@nexusvend/core/money";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import type { databaseSchema } from "@nexusvend/db/schema";
import { createLedgerService } from "./ledger.js";

type Database = NodePgDatabase<typeof databaseSchema>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Queryable = Pick<Transaction, "execute">;

export type PaystackFinalOutcome = "credited" | "unmatched" | "rejected" | "needs_review";

export interface PaystackWebhookConfig {
  webhookSecret?: string;
  legacySecret?: string;
  nowSeconds?: () => number;
  maxBodyBytes?: number;
}

export interface PaystackVerificationClient {
  verifyTransaction(reference: string): Promise<unknown>;
}

export interface PaystackWebhookLogger {
  info(message: string): void;
}

export interface PaystackWebhookInput {
  rawBody: Buffer | Uint8Array;
  headers: Record<string, string | undefined>;
}

export interface PaystackWebhookResult {
  status: number;
  outcome: PaystackFinalOutcome | "ignored" | "unauthenticated" | "invalid_body";
  replayed?: boolean;
}


interface VerifyData {
  status?: unknown;
  reference?: unknown;
  amount?: unknown;
  currency?: unknown;
  channel?: unknown;
  fees?: unknown;
  customer?: { customer_code?: unknown } | null;
}

const FINAL_OUTCOMES = new Set<PaystackFinalOutcome>([
  "credited",
  "unmatched",
  "rejected",
  "needs_review"
]);

function isFinalOutcome(value: unknown): value is PaystackFinalOutcome {
  return typeof value === "string" && FINAL_OUTCOMES.has(value as PaystackFinalOutcome);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safePositiveInteger(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
    ? value
    : null;
}

function safeFee(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
    ? value
    : null;
}

function headerValue(headers: Record<string, string | undefined>, name: string): string | undefined {
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : undefined;
}

export function hashPaystackWebhookBody(rawBody: Buffer | Uint8Array): string {
  return createHash("sha256").update(rawBody).digest("hex");
}

function safeEqualHex(expected: string, supplied: string): boolean {
  if (!/^[0-9a-f]{128}$/i.test(supplied) || !/^[0-9a-f]{128}$/i.test(expected)) return false;
  const expectedBytes = Buffer.from(expected, "hex");
  const suppliedBytes = Buffer.from(supplied, "hex");
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}

export function verifyPaystackWebhookSignature(
  rawBody: Uint8Array,
  headers: Record<string, string | undefined>,
  config: PaystackWebhookConfig
): boolean {
  const modern = headerValue(headers, "paystack-signature");
  if (modern && config.webhookSecret) {
    let timestamp: string | undefined;
    const signatures: string[] = [];
    for (const part of modern.split(",")) {
      const separator = part.indexOf("=");
      if (separator < 0) continue;
      const key = part.slice(0, separator).trim();
      const value = part.slice(separator + 1).trim();
      if (key === "t") {
        if (timestamp !== undefined || !/^[0-9]{1,12}$/.test(value)) return false;
        timestamp = value;
      } else if (key === "v1") {
        const keySeparator = value.indexOf(":");
        if (keySeparator <= 0) continue;
        signatures.push(value.slice(keySeparator + 1));
      }
    }
    if (!timestamp || signatures.length === 0) return false;
    const timestampSeconds = Number(timestamp);
    const nowSeconds = (config.nowSeconds ?? (() => Math.floor(Date.now() / 1000)))();
    if (!Number.isSafeInteger(nowSeconds) || Math.abs(nowSeconds - timestampSeconds) > 300) return false;
    const expected = createHmac("sha512", config.webhookSecret)
      .update(Buffer.from(timestamp, "utf8"))
      .update(Buffer.from(".", "utf8"))
      .update(rawBody)
      .digest("hex");
    return signatures.some((signature) => safeEqualHex(expected, signature));
  }

  const legacy = headerValue(headers, "x-paystack-signature");
  if (!legacy || !config.legacySecret) return false;
  const expected = createHmac("sha512", config.legacySecret).update(rawBody).digest("hex");
  return safeEqualHex(expected, legacy);
}

function referenceFromEvent(event: Record<string, unknown>): string | null {
  const data = event["data"];
  if (!isRecord(data)) return null;
  const reference = data["reference"];
  return typeof reference === "string" && reference.trim().length > 0
    ? reference.trim()
    : null;
}

function verifiedData(value: unknown): VerifyData | null {
  if (!isRecord(value) || value["status"] !== true || !isRecord(value["data"])) return null;
  const data = value["data"];
  if (data["status"] !== "success") return null;
  return data as VerifyData;
}

async function existingFinalOutcome(db: Queryable, reference: string): Promise<PaystackFinalOutcome | null> {
  const result = await db.execute(sql<{ outcome: string }>`
    SELECT outcome FROM paystack_webhook_events WHERE reference = ${reference} LIMIT 1
  `);
  const outcome: unknown = result.rows[0]?.["outcome"];
  return isFinalOutcome(outcome) ? outcome : null;
}

async function persistOutcome(
  tx: Transaction,
  input: {
    reference: string;
    eventType: string;
    bodySha256: string;
    webhookAmount: number | null;
    verifiedAmount: number | null;
    fees: number | null;
    currency: string | null;
    outcome: PaystackFinalOutcome;
    reason?: string;
    dvaId?: string | null;
    walletId?: string | null;
    ledgerEntryId?: string | null;
  }
): Promise<void> {
  await tx.execute(sql`
    UPDATE paystack_webhook_events
    SET
      webhook_amount_kobo = ${input.webhookAmount},
      verified_amount_kobo = ${input.verifiedAmount},
      fees_kobo = ${input.fees},
      currency = ${input.currency},
      virtual_account_id = ${input.dvaId ?? null},
      wallet_id = ${input.walletId ?? null},
      ledger_entry_id = ${input.ledgerEntryId ?? null},
      outcome = ${input.outcome},
      review_reason = ${input.reason ?? null},
      processed_at = now()
    WHERE reference = ${input.reference}
  `);
}

export function createPaystackWebhookService(options: {
  db: Database;
  config: PaystackWebhookConfig;
  verificationClient: PaystackVerificationClient;
  logger: PaystackWebhookLogger;
}) {
  const { db, config, verificationClient, logger } = options;

  async function handle(input: PaystackWebhookInput): Promise<PaystackWebhookResult> {
    const rawBody = Buffer.from(input.rawBody);
    const bodySha256 = hashPaystackWebhookBody(rawBody);
    const maxBodyBytes = config.maxBodyBytes ?? 1_048_576;
    if (rawBody.byteLength > maxBodyBytes) return { status: 413, outcome: "invalid_body" };

    if (!verifyPaystackWebhookSignature(rawBody, input.headers, config)) {
      return { status: 401, outcome: "unauthenticated" };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString("utf8")) as unknown;
    } catch {
      return { status: 400, outcome: "invalid_body" };
    }
    if (!isRecord(parsed) || typeof parsed["event"] !== "string") {
      return { status: 400, outcome: "invalid_body" };
    }

    const eventType = parsed["event"];
    if (eventType !== "charge.success") {
      // Assignment and customer-identification notifications are not transaction-reference records.
      if (
        eventType.startsWith("dedicatedaccount.assign.") ||
        eventType.startsWith("customeridentification.")
      ) {
        logger.info(`event_type=${eventType} body_sha256=${bodySha256}`);
      }
      return { status: 200, outcome: "ignored" };
    }

    const reference = referenceFromEvent(parsed);
    if (!reference) {
      logger.info(`event_type=${eventType} body_sha256=${bodySha256}`);
      return { status: 200, outcome: "ignored" };
    }

    // Fast replay check: a final audit outcome needs no external verification call.
    const previous = await existingFinalOutcome(db, reference);
    if (previous) return { status: 200, outcome: previous, replayed: true };

    let verification: unknown;
    try {
      verification = await verificationClient.verifyTransaction(reference);
    } catch {
      return { status: 503, outcome: "needs_review" };
    }

    const data = verifiedData(verification);
    if (!data) {
      return db.transaction(async (tx) => {
        const inserted = await tx.execute(sql<{ reference: string }>`
          INSERT INTO paystack_webhook_events (reference, event_type, body_sha256, outcome)
          VALUES (${reference}, ${eventType}, ${bodySha256}, 'needs_review')
          ON CONFLICT (reference) DO NOTHING
          RETURNING reference
        `);
        const locked = await tx.execute(sql`
          SELECT outcome FROM paystack_webhook_events WHERE reference = ${reference} FOR UPDATE
        `);
        const current: unknown = locked.rows[0]?.["outcome"];
        if (inserted.rows.length === 0 && isFinalOutcome(current)) {
          return { status: 200, outcome: current, replayed: true };
        }
        if (!current) throw new Error("Paystack audit row was not available after insert.");
        await persistOutcome(tx, {
          reference, eventType, bodySha256, webhookAmount: null, verifiedAmount: null,
          fees: null, currency: null, outcome: "rejected", reason: "verification_not_successful"
        });
        return { status: 200, outcome: "rejected" };
      });
    }

    const eventData = isRecord(parsed["data"]) ? parsed["data"] : {};
    const webhookAmount = safePositiveInteger(eventData["amount"]);
    const verifiedAmount = safePositiveInteger(data.amount);
    const fees = safeFee(data.fees);
    const currency = typeof data.currency === "string" ? data.currency : null;
    const verifiedReference = typeof data.reference === "string" ? data.reference : null;
    const customerCode = isRecord(data.customer) && typeof data.customer.customer_code === "string"
      ? data.customer.customer_code : null;
    const webhookAuthorization = isRecord(eventData["authorization"]) ? eventData["authorization"] : {};
    const accountNumber = typeof webhookAuthorization["receiver_bank_account_number"] === "string"
      ? webhookAuthorization["receiver_bank_account_number"] : null;

    return db.transaction(async (tx) => {
      const inserted = await tx.execute(sql<{ reference: string }>`
        INSERT INTO paystack_webhook_events (reference, event_type, body_sha256, webhook_amount_kobo, outcome)
        VALUES (${reference}, ${eventType}, ${bodySha256}, ${webhookAmount}, 'needs_review')
        ON CONFLICT (reference) DO NOTHING
        RETURNING reference
      `);
      const locked = await tx.execute(sql`
        SELECT outcome FROM paystack_webhook_events WHERE reference = ${reference} FOR UPDATE
      `);
      const current: unknown = locked.rows[0]?.["outcome"];
      if (inserted.rows.length === 0 && isFinalOutcome(current)) {
        return { status: 200, outcome: current, replayed: true };
      }
      if (!current) throw new Error("Paystack audit row was not available after insert.");

      const finish = async (
        outcome: PaystackFinalOutcome,
        reason?: string,
        dvaId?: string | null,
        walletId?: string | null,
        ledgerEntryId?: string | null
      ) => {
        await persistOutcome(tx, {
          reference, eventType, bodySha256, webhookAmount, verifiedAmount, fees, currency,
          outcome,
          ...(reason !== undefined ? { reason } : {}),
          ...(dvaId !== undefined ? { dvaId } : {}),
          ...(walletId !== undefined ? { walletId } : {}),
          ...(ledgerEntryId !== undefined ? { ledgerEntryId } : {})
        });
        return { status: 200, outcome };
      };

      if (verifiedReference !== reference) return finish("needs_review", "verified_reference_mismatch");
      if (!webhookAmount || !verifiedAmount) return finish("rejected", "invalid_amount");
      if (webhookAmount !== verifiedAmount) return finish("needs_review", "webhook_verified_amount_mismatch");
      if (currency !== "NGN") return finish("rejected", "unsupported_currency");
      if (data.channel !== "dedicated_nuban") return finish("rejected", "unsupported_channel");

      const accountMatch = accountNumber
        ? await tx.execute(sql`
            SELECT id, user_id FROM paystack_virtual_accounts
            WHERE account_number = ${accountNumber} AND status = 'active' LIMIT 1
          `)
        : { rows: [] as Array<{ id: string; user_id: string }> };
      const customerMatch = customerCode
        ? await tx.execute(sql`
            SELECT id, user_id FROM paystack_virtual_accounts
            WHERE customer_code = ${customerCode} AND status = 'active' LIMIT 1
          `)
        : { rows: [] as Array<{ id: string; user_id: string }> };
      const accountCandidate = accountMatch.rows[0];
      const customerCandidate = customerMatch.rows[0];
      const accountDva = accountCandidate &&
        typeof accountCandidate["id"] === "string" && typeof accountCandidate["user_id"] === "string"
        ? { id: accountCandidate["id"], user_id: accountCandidate["user_id"] }
        : undefined;
      const customerDva = customerCandidate &&
        typeof customerCandidate["id"] === "string" && typeof customerCandidate["user_id"] === "string"
        ? { id: customerCandidate["id"], user_id: customerCandidate["user_id"] }
        : undefined;

      if (accountDva && customerDva && accountDva.id !== customerDva.id) {
        return finish("needs_review", "account_and_customer_resolve_to_different_accounts");
      }
      if (accountNumber && customerCode && Boolean(accountDva) !== Boolean(customerDva)) {
        return finish("needs_review", "account_and_customer_cross_check_incomplete");
      }
      const dva = accountDva ?? customerDva;
      if (!dva) return finish("unmatched", "virtual_account_not_found");

      const scopedLedger = createLedgerService({ db: tx });
      const wallet = await scopedLedger.getWalletByUserId({ userId: dva.user_id });
      if (!wallet) return finish("needs_review", "wallet_not_found", dva.id);

      const credit = await scopedLedger.creditWallet({
        walletId: wallet.walletId,
        amountKobo: verifiedAmount as Kobo,
        idempotencyKey: `paystack:${reference}`
      });
      if (!credit.ok) {
        return finish("needs_review", credit.reason, dva.id, wallet.walletId);
      }
      return finish("credited", undefined, dva.id, wallet.walletId, credit.ledgerEntryId);
    });
  }

  return { handle };
}
