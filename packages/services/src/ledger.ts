import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import {
  applyCapture,
  applyCredit,
  applyDebit,
  applyHold,
  applyRelease
} from "@nexusvend/core/ledger-rules";
import { assertKobo } from "@nexusvend/core/money";
import type { Kobo } from "@nexusvend/core/money";
import type { databaseSchema } from "@nexusvend/db/schema";

type LedgerDatabase = NodePgDatabase<typeof databaseSchema>;
type LedgerTransaction = Parameters<
  Parameters<LedgerDatabase["transaction"]>[0]
>[0];
type LedgerTransactionHost = Pick<LedgerDatabase, "transaction">;

type LedgerEntryType = "credit" | "debit" | "hold" | "capture" | "release";

export type LedgerFailureReason =
  | "insufficient_funds"
  | "insufficient_held_funds"
  | "balance_limit_exceeded"
  | "wallet_not_found"
  | "hold_not_found"
  | "hold_not_active"
  | "idempotency_conflict";

export type LedgerOperationResult =
  | {
      ok: true;
      replayed: boolean;
      ledgerEntryId: string;
      walletId: string;
      type: LedgerEntryType;
      amountKobo: Kobo;
      balanceKobo: Kobo;
      heldKobo: Kobo;
      holdId: string | null;
    }
  | {
      ok: false;
      reason: LedgerFailureReason;
    };

export interface WalletAmountInput {
  walletId: string;
  amountKobo: Kobo;
  idempotencyKey: string;
}

export interface HoldResolutionInput {
  walletId: string;
  holdId: string;
  idempotencyKey: string;
}

export interface CreateLedgerServiceOptions {
  db: LedgerTransactionHost;
}

export class LedgerInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LedgerInputError";
  }
}

export interface WalletSnapshot {
  walletId: string;
  balanceKobo: Kobo;
  heldKobo: Kobo;
  availableKobo: Kobo;
}

export type WalletConsistencyResult =
  | { ok: true; consistent: true }
  | {
      ok: true;
      consistent: false;
      details: {
        ledgerBalanceKobo: number;
        ledgerHeldKobo: number;
        walletBalanceKobo: number;
        walletHeldKobo: number;
        latestBalanceKobo: number;
        latestHeldKobo: number;
        entryCount: number;
      };
    }
  | { ok: false; reason: "wallet_not_found" };

interface WalletRow {
  id: string;
  balance_kobo: string | number;
  held_kobo: string | number;
}

interface HoldRow {
  id: string;
  wallet_id: string;
  amount_kobo: string | number;
  status: string;
}

interface LedgerRow {
  id: string;
  wallet_id: string;
  type: LedgerEntryType;
  amount_kobo: string | number;
  balance_after_kobo: string | number;
  held_after_kobo: string | number;
  hold_id: string | null;
}

function resultRows<T>(result: { rows: T[] }): T[] {
  return result.rows;
}

function toKobo(value: string | number): Kobo {
  const amount = typeof value === "number" ? value : Number(value);
  return assertKobo(amount);
}

function toKoboFromUnknown(value: unknown): Kobo {
  if (typeof value !== "number" && typeof value !== "string") {
    throw new Error("Database returned an invalid monetary value.");
  }
  return toKobo(value);
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new Error(`Database returned an invalid ${field}.`);
  }
  return value;
}

function validateIdempotencyKey(key: string): void {
  if (
    typeof key !== "string" ||
    key.length < 1 ||
    key.length > 200 ||
    key.trim().length === 0
  ) {
    throw new LedgerInputError("Idempotency key must contain between 1 and 200 non-whitespace characters.");
  }
}

function validateIdentifier(value: string, field: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new LedgerInputError(`${field} is required.`);
  }
}

function validateAmount(amount: Kobo): Kobo {
  const valid = assertKobo(amount);
  if (valid === 0) {
    throw new LedgerInputError("Ledger operation amount must be positive.");
  }
  return valid;
}

async function lockIdempotencyKey(
  transaction: LedgerTransaction,
  key: string
): Promise<void> {
  // Serialize use of a globally unique key before wallet locking.
  // The hash is used only as a PostgreSQL advisory-lock identifier.
  await transaction.execute(sql`
    SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))
  `);
}

async function findEntryByKey(
  transaction: LedgerTransaction,
  key: string
): Promise<LedgerRow | null> {
  const found = resultRows(
    await transaction.execute(sql`
      SELECT
        id,
        wallet_id,
        type,
        amount_kobo,
        balance_after_kobo,
        held_after_kobo,
        hold_id
      FROM ledger_entries
      WHERE idempotency_key = ${key}
      LIMIT 1
    `)
  ) as unknown as LedgerRow[];

  return found[0] ?? null;
}

function replayResult(
  entry: LedgerRow,
  expected: {
    walletId: string;
    type: LedgerEntryType;
    amountKobo?: Kobo;
    holdId?: string | null;
  }
): LedgerOperationResult {
  const matches =
    entry.wallet_id === expected.walletId &&
    entry.type === expected.type &&
    (expected.amountKobo === undefined ||
      toKobo(entry.amount_kobo) === expected.amountKobo) &&
    (expected.holdId === undefined ||
      entry.hold_id === expected.holdId);

  if (!matches) {
    return { ok: false, reason: "idempotency_conflict" };
  }

  return {
    ok: true,
    replayed: true,
    ledgerEntryId: entry.id,
    walletId: entry.wallet_id,
    type: entry.type,
    amountKobo: toKobo(entry.amount_kobo),
    balanceKobo: toKobo(entry.balance_after_kobo),
    heldKobo: toKobo(entry.held_after_kobo),
    holdId: entry.hold_id
  };
}

async function lockWallet(
  transaction: LedgerTransaction,
  walletId: string
): Promise<WalletRow | null> {
  const found = resultRows(
    await transaction.execute(sql`
      SELECT id, balance_kobo, held_kobo
      FROM wallets
      WHERE id = ${walletId}
      FOR UPDATE
    `)
  ) as unknown as WalletRow[];

  return found[0] ?? null;
}

async function appendEntry(
  transaction: LedgerTransaction,
  input: {
    walletId: string;
    type: LedgerEntryType;
    amountKobo: Kobo;
    balanceKobo: Kobo;
    heldKobo: Kobo;
    holdId: string | null;
    idempotencyKey: string;
  }
): Promise<string> {
  const inserted = resultRows(
    await transaction.execute(sql`
      INSERT INTO ledger_entries (
        wallet_id,
        type,
        amount_kobo,
        balance_after_kobo,
        held_after_kobo,
        hold_id,
        idempotency_key
      )
      VALUES (
        ${input.walletId},
        ${input.type},
        ${input.amountKobo},
        ${input.balanceKobo},
        ${input.heldKobo},
        ${input.holdId},
        ${input.idempotencyKey}
      )
      RETURNING id
    `)
  ) as Array<{ id: string }>;

  const entry = inserted[0];
  if (!entry) {
    throw new Error("Ledger entry insertion did not return an identifier.");
  }
  return entry.id;
}

async function updateWallet(
  transaction: LedgerTransaction,
  walletId: string,
  oldBalanceKobo: Kobo,
  oldHeldKobo: Kobo,
  balanceKobo: Kobo,
  heldKobo: Kobo
): Promise<void> {
  const updated = resultRows(
    await transaction.execute(sql`
      UPDATE wallets
      SET
        balance_kobo = ${balanceKobo},
        held_kobo = ${heldKobo},
        updated_at = now()
      WHERE
        id = ${walletId}
        AND balance_kobo = ${oldBalanceKobo}
        AND held_kobo = ${oldHeldKobo}
      RETURNING id
    `)
  );
  if (updated.length !== 1) {
    throw new Error("Wallet state changed unexpectedly during a locked ledger operation.");
  }
}

function successfulResult(input: {
  ledgerEntryId: string;
  walletId: string;
  type: LedgerEntryType;
  amountKobo: Kobo;
  balanceKobo: Kobo;
  heldKobo: Kobo;
  holdId: string | null;
}): LedgerOperationResult {
  return { ok: true, replayed: false, ...input };
}

export function createLedgerService(options: CreateLedgerServiceOptions) {
  const { db } = options;

  async function applyWalletAmount(
    type: "credit" | "debit",
    input: WalletAmountInput
  ): Promise<LedgerOperationResult> {
    validateIdentifier(input.walletId, "Wallet ID");
    validateIdempotencyKey(input.idempotencyKey);
    const amountKobo = validateAmount(input.amountKobo);

    return db.transaction(async (transaction) => {
      await lockIdempotencyKey(transaction, input.idempotencyKey);

      const previous = await findEntryByKey(transaction, input.idempotencyKey);
      if (previous) {
        return replayResult(previous, {
          walletId: input.walletId,
          type,
          amountKobo,
          holdId: null
        });
      }

      const wallet = await lockWallet(transaction, input.walletId);
      if (!wallet) {
        return { ok: false, reason: "wallet_not_found" };
      }

      const state = {
        balanceKobo: toKobo(wallet.balance_kobo),
        heldKobo: toKobo(wallet.held_kobo)
      };
      const decision = type === "credit"
        ? applyCredit(state, amountKobo)
        : applyDebit(state, amountKobo);

      if (!decision.ok) {
        return decision;
      }

      await updateWallet(
        transaction,
        input.walletId,
        state.balanceKobo,
        state.heldKobo,
        decision.next.balanceKobo,
        decision.next.heldKobo
      );

      const ledgerEntryId = await appendEntry(transaction, {
        walletId: input.walletId,
        type,
        amountKobo,
        balanceKobo: decision.next.balanceKobo,
        heldKobo: decision.next.heldKobo,
        holdId: null,
        idempotencyKey: input.idempotencyKey
      });

      return successfulResult({
        ledgerEntryId,
        walletId: input.walletId,
        type,
        amountKobo,
        balanceKobo: decision.next.balanceKobo,
        heldKobo: decision.next.heldKobo,
        holdId: null
      });
    });
  }

  async function getWallet(input: { walletId: string }): Promise<WalletSnapshot | null> {
    validateIdentifier(input.walletId, "Wallet ID");
    return db.transaction(async (transaction) => {
      const rows = resultRows(
        await transaction.execute(sql<WalletRow>`
          SELECT id, balance_kobo, held_kobo
          FROM wallets
          WHERE id = ${input.walletId}
        `)
      );
      const wallet = rows[0];
      if (!wallet) return null;
      const balanceKobo = toKoboFromUnknown(wallet["balance_kobo"]);
      const heldKobo = toKoboFromUnknown(wallet["held_kobo"]);
      return {
        walletId: requiredString(wallet["id"], "wallet ID"),
        balanceKobo,
        heldKobo,
        availableKobo: assertKobo(balanceKobo - heldKobo)
      };
    });
  }

  async function getWalletByUserId(input: { userId: string }): Promise<WalletSnapshot | null> {
    validateIdentifier(input.userId, "User ID");
    return db.transaction(async (transaction) => {
      const rows = resultRows(
        await transaction.execute(sql<WalletRow>`
          SELECT id, balance_kobo, held_kobo
          FROM wallets
          WHERE user_id = ${input.userId}
        `)
      );
      const wallet = rows[0];
      if (!wallet) return null;
      const balanceKobo = toKoboFromUnknown(wallet["balance_kobo"]);
      const heldKobo = toKoboFromUnknown(wallet["held_kobo"]);
      return {
        walletId: requiredString(wallet["id"], "wallet ID"),
        balanceKobo,
        heldKobo,
        availableKobo: assertKobo(balanceKobo - heldKobo)
      };
    });
  }

  async function verifyWalletConsistency(input: { walletId: string }): Promise<WalletConsistencyResult> {
    validateIdentifier(input.walletId, "Wallet ID");
    return db.transaction(async (transaction) => {
      // One SQL statement gives all comparisons the same PostgreSQL MVCC snapshot.
      const rows = resultRows(
        await transaction.execute(sql<{
          wallet_balance_kobo: string | number;
          wallet_held_kobo: string | number;
          ledger_balance_kobo: string | number;
          ledger_held_kobo: string | number;
          latest_balance_kobo: string | number | null;
          latest_held_kobo: string | number | null;
          entry_count: string | number;
        }>`
          WITH wallet AS (
            SELECT id, balance_kobo, held_kobo
            FROM wallets
            WHERE id = ${input.walletId}
          ),
          ledger_totals AS (
            SELECT
              COALESCE(SUM(CASE
                WHEN type = 'credit' THEN amount_kobo
                WHEN type IN ('debit', 'capture') THEN -amount_kobo
                ELSE 0
              END), 0) AS ledger_balance_kobo,
              COALESCE(SUM(CASE
                WHEN type = 'hold' THEN amount_kobo
                WHEN type IN ('capture', 'release') THEN -amount_kobo
                ELSE 0
              END), 0) AS ledger_held_kobo,
              COUNT(*) AS entry_count
            FROM ledger_entries
            WHERE wallet_id = ${input.walletId}
          ),
          latest AS (
            SELECT balance_after_kobo, held_after_kobo
            FROM ledger_entries
            WHERE wallet_id = ${input.walletId}
            ORDER BY seq DESC
            LIMIT 1
          )
          SELECT
            wallet.balance_kobo AS wallet_balance_kobo,
            wallet.held_kobo AS wallet_held_kobo,
            ledger_totals.ledger_balance_kobo,
            ledger_totals.ledger_held_kobo,
            latest.balance_after_kobo AS latest_balance_kobo,
            latest.held_after_kobo AS latest_held_kobo,
            ledger_totals.entry_count
          FROM wallet
          CROSS JOIN ledger_totals
          LEFT JOIN latest ON TRUE
        `)
      );
      const row = rows[0];
      if (!row) return { ok: false, reason: "wallet_not_found" };
      const latestBalance = row["latest_balance_kobo"];
      const latestHeld = row["latest_held_kobo"];
      const details = {
        ledgerBalanceKobo: Number(row["ledger_balance_kobo"]),
        ledgerHeldKobo: Number(row["ledger_held_kobo"]),
        walletBalanceKobo: Number(row["wallet_balance_kobo"]),
        walletHeldKobo: Number(row["wallet_held_kobo"]),
        latestBalanceKobo: latestBalance === null ? 0 : Number(latestBalance),
        latestHeldKobo: latestHeld === null ? 0 : Number(latestHeld),
        entryCount: Number(row["entry_count"])
      };
      const consistent =
        details.ledgerBalanceKobo === details.walletBalanceKobo &&
        details.ledgerHeldKobo === details.walletHeldKobo &&
        details.ledgerBalanceKobo === details.latestBalanceKobo &&
        details.ledgerHeldKobo === details.latestHeldKobo &&
        (details.entryCount !== 0 ||
          (details.walletBalanceKobo === 0 && details.walletHeldKobo === 0));
      return consistent
        ? { ok: true, consistent: true }
        : { ok: true, consistent: false, details };
    });
  }

  async function creditWallet(
    input: WalletAmountInput
  ): Promise<LedgerOperationResult> {
    return applyWalletAmount("credit", input);
  }

  async function debitWallet(
    input: WalletAmountInput
  ): Promise<LedgerOperationResult> {
    return applyWalletAmount("debit", input);
  }

  async function placeHold(
    input: WalletAmountInput
  ): Promise<LedgerOperationResult> {
    validateIdentifier(input.walletId, "Wallet ID");
    validateIdempotencyKey(input.idempotencyKey);
    const amountKobo = validateAmount(input.amountKobo);

    return db.transaction(async (transaction) => {
      await lockIdempotencyKey(transaction, input.idempotencyKey);

      const previous = await findEntryByKey(transaction, input.idempotencyKey);
      if (previous) {
        return replayResult(previous, {
          walletId: input.walletId,
          type: "hold",
          amountKobo,
          holdId: previous.hold_id
        });
      }

      const wallet = await lockWallet(transaction, input.walletId);
      if (!wallet) {
        return { ok: false, reason: "wallet_not_found" };
      }

      const state = {
        balanceKobo: toKobo(wallet.balance_kobo),
        heldKobo: toKobo(wallet.held_kobo)
      };
      const decision = applyHold(state, amountKobo);
      if (!decision.ok) {
        return decision;
      }

      const holdRows = resultRows(
        await transaction.execute(sql`
          INSERT INTO wallet_holds (
            wallet_id,
            amount_kobo,
            status,
            idempotency_key
          )
          VALUES (
            ${input.walletId},
            ${amountKobo},
            'active',
            ${input.idempotencyKey}
          )
          RETURNING id
        `)
      ) as Array<{ id: string }>;

      const hold = holdRows[0];
      if (!hold) {
        throw new Error("Wallet hold insertion did not return an identifier.");
      }

      await updateWallet(
        transaction,
        input.walletId,
        state.balanceKobo,
        state.heldKobo,
        decision.next.balanceKobo,
        decision.next.heldKobo
      );

      const ledgerEntryId = await appendEntry(transaction, {
        walletId: input.walletId,
        type: "hold",
        amountKobo,
        balanceKobo: decision.next.balanceKobo,
        heldKobo: decision.next.heldKobo,
        holdId: hold.id,
        idempotencyKey: input.idempotencyKey
      });

      return successfulResult({
        ledgerEntryId,
        walletId: input.walletId,
        type: "hold",
        amountKobo,
        balanceKobo: decision.next.balanceKobo,
        heldKobo: decision.next.heldKobo,
        holdId: hold.id
      });
    });
  }

  async function resolveHold(
    type: "capture" | "release",
    input: HoldResolutionInput
  ): Promise<LedgerOperationResult> {
    validateIdentifier(input.walletId, "Wallet ID");
    validateIdentifier(input.holdId, "Hold ID");
    validateIdempotencyKey(input.idempotencyKey);

    return db.transaction(async (transaction) => {
      await lockIdempotencyKey(transaction, input.idempotencyKey);

      const previous = await findEntryByKey(transaction, input.idempotencyKey);
      if (previous) {
        return replayResult(previous, {
          walletId: input.walletId,
          type,
          holdId: input.holdId
        });
      }

      const wallet = await lockWallet(transaction, input.walletId);
      if (!wallet) {
        return { ok: false, reason: "wallet_not_found" };
      }

      const holdRows = resultRows(
        await transaction.execute(sql`
          SELECT id, wallet_id, amount_kobo, status
          FROM wallet_holds
          WHERE id = ${input.holdId}
          FOR UPDATE
        `)
      ) as unknown as HoldRow[];

      const hold = holdRows[0];
      if (!hold || hold.wallet_id !== input.walletId) {
        return { ok: false, reason: "hold_not_found" };
      }
      if (hold.status !== "active") {
        return { ok: false, reason: "hold_not_active" };
      }

      const amountKobo = toKobo(hold.amount_kobo);
      const state = {
        balanceKobo: toKobo(wallet.balance_kobo),
        heldKobo: toKobo(wallet.held_kobo)
      };
      const decision = type === "capture"
        ? applyCapture(state, amountKobo)
        : applyRelease(state, amountKobo);

      if (!decision.ok) {
        return decision;
      }

      const resolved = resultRows(
        await transaction.execute(sql`
          UPDATE wallet_holds
          SET
            status = ${type === "capture" ? "captured" : "released"},
            resolved_at = now()
          WHERE
            id = ${input.holdId}
            AND status = 'active'
          RETURNING id
        `)
      );

      if (resolved.length !== 1) {
        return { ok: false, reason: "hold_not_active" };
      }

      await updateWallet(
        transaction,
        input.walletId,
        state.balanceKobo,
        state.heldKobo,
        decision.next.balanceKobo,
        decision.next.heldKobo
      );

      const ledgerEntryId = await appendEntry(transaction, {
        walletId: input.walletId,
        type,
        amountKobo,
        balanceKobo: decision.next.balanceKobo,
        heldKobo: decision.next.heldKobo,
        holdId: input.holdId,
        idempotencyKey: input.idempotencyKey
      });

      return successfulResult({
        ledgerEntryId,
        walletId: input.walletId,
        type,
        amountKobo,
        balanceKobo: decision.next.balanceKobo,
        heldKobo: decision.next.heldKobo,
        holdId: input.holdId
      });
    });
  }

  async function captureHold(
    input: HoldResolutionInput
  ): Promise<LedgerOperationResult> {
    return resolveHold("capture", input);
  }

  async function releaseHold(
    input: HoldResolutionInput
  ): Promise<LedgerOperationResult> {
    return resolveHold("release", input);
  }

  return {
    creditWallet,
    debitWallet,
    placeHold,
    captureHold,
    releaseHold,
    getWallet,
    getWalletByUserId,
    verifyWalletConsistency
  };
}
