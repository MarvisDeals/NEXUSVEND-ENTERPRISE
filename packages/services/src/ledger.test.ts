import {
  afterAll,
  describe,
  expect,
  it
} from "vitest";
import { randomInt, randomUUID } from "node:crypto";
import { Pool } from "pg";

import { createDb } from "@nexusvend/db";
import { assertKobo } from "@nexusvend/core/money";
import { createLedgerService } from "./ledger.js";

const testDatabaseUrl = process.env["TEST_DATABASE_URL"];
if (!testDatabaseUrl) {
  throw new Error("TEST_DATABASE_URL is required for ledger integration tests.");
}

const cleanupPool = new Pool({
  connectionString: testDatabaseUrl,
  max: 4,
  connectionTimeoutMillis: 10_000
});
const database = createDb(testDatabaseUrl);
const ledger = createLedgerService({ db: database.db });

const TEST_RUN_ID = randomUUID();
function idempotencyKey(value: string): string {
  return `${TEST_RUN_ID}:${value}`;
}

async function createWallet(): Promise<string> {
  const suffix = String(randomInt(100_000_000, 999_999_999));
  const phone = `+2348${suffix.slice(0, 9)}`;

  const user = await cleanupPool.query<{ id: string }>(
    "INSERT INTO users (phone) VALUES ($1) RETURNING id",
    [phone]
  );
  const userId = user.rows[0]?.id;
  if (!userId) {
    throw new Error("Test user creation failed.");
  }

  const wallet = await cleanupPool.query<{ id: string }>(
    "INSERT INTO wallets (user_id) VALUES ($1) RETURNING id",
    [userId]
  );
  const walletId = wallet.rows[0]?.id;
  if (!walletId) {
    throw new Error("Test wallet creation failed.");
  }
  return walletId;
}

async function readWallet(walletId: string): Promise<{
  balance: string;
  held: string;
}> {
  const result = await cleanupPool.query<{
    balance_kobo: string;
    held_kobo: string;
  }>(
    "SELECT balance_kobo, held_kobo FROM wallets WHERE id = $1",
    [walletId]
  );
  const wallet = result.rows[0];
  if (!wallet) {
    throw new Error("Test wallet was not found.");
  }
  return {
    balance: wallet.balance_kobo,
    held: wallet.held_kobo
  };
}

async function countEntries(walletId: string): Promise<number> {
  const result = await cleanupPool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM ledger_entries WHERE wallet_id = $1",
    [walletId]
  );
  return Number(result.rows[0]?.count ?? "0");
}



async function readLedgerEntry(key: string): Promise<{
  type: string; amount_kobo: string; balance_after_kobo: string;
  held_after_kobo: string; hold_id: string | null; idempotency_key: string;
} | null> {
  const result = await cleanupPool.query<{
    type: string; amount_kobo: string; balance_after_kobo: string;
    held_after_kobo: string; hold_id: string | null; idempotency_key: string;
  }>("SELECT type, amount_kobo, balance_after_kobo, held_after_kobo, hold_id, idempotency_key FROM ledger_entries WHERE idempotency_key = $1", [key]);
  return result.rows[0] ?? null;
}
async function countHolds(walletId: string): Promise<number> {
  const result = await cleanupPool.query<{ count: string }>("SELECT COUNT(*)::text AS count FROM wallet_holds WHERE wallet_id = $1", [walletId]);
  return Number(result.rows[0]?.count ?? "0");
}

afterAll(async () => {
  await database.close();
  await cleanupPool.end();
});

describe("transactional wallet ledger service", () => {
  it("credits a wallet and appends its balance snapshot", async () => {
    const walletId = await createWallet();

    const result = await ledger.creditWallet({
      walletId,
      amountKobo: assertKobo(25000),
      idempotencyKey: idempotencyKey("ledger-credit-basic")
    });

    expect(result).toMatchObject({
      ok: true,
      replayed: false,
      type: "credit",
      amountKobo: 25_000,
      balanceKobo: 25_000,
      heldKobo: 0,
      holdId: null
    });
    expect(await readWallet(walletId)).toEqual({
      balance: "25000",
      held: "0"
    });
    expect(await countEntries(walletId)).toBe(1);
  });

  it("debits only available funds", async () => {
    const walletId = await createWallet();
    await ledger.creditWallet({
      walletId,
      amountKobo: assertKobo(10000),
      idempotencyKey: idempotencyKey("ledger-debit-fund")
    });

    const result = await ledger.debitWallet({
      walletId,
      amountKobo: assertKobo(4000),
      idempotencyKey: idempotencyKey("ledger-debit-basic")
    });

    expect(result).toMatchObject({
      ok: true,
      type: "debit",
      balanceKobo: 6_000,
      heldKobo: 0
    });
    expect(await readWallet(walletId)).toEqual({
      balance: "6000",
      held: "0"
    });
  });

  it("rejects an insufficient debit without changing the wallet or ledger", async () => {
    const walletId = await createWallet();
    await ledger.creditWallet({
      walletId,
      amountKobo: assertKobo(2000),
      idempotencyKey: idempotencyKey("ledger-insufficient-fund")
    });

    const beforeCount = await countEntries(walletId);
    const result = await ledger.debitWallet({
      walletId,
      amountKobo: assertKobo(2001),
      idempotencyKey: idempotencyKey("ledger-insufficient-debit")
    });

    expect(result).toEqual({
      ok: false,
      reason: "insufficient_funds"
    });
    expect(await readWallet(walletId)).toEqual({
      balance: "2000",
      held: "0"
    });
    expect(await countEntries(walletId)).toBe(beforeCount);
  });

  it("places a hold without reducing the wallet balance", async () => {
    const walletId = await createWallet();
    await ledger.creditWallet({
      walletId,
      amountKobo: assertKobo(12000),
      idempotencyKey: idempotencyKey("ledger-hold-fund")
    });

    const result = await ledger.placeHold({
      walletId,
      amountKobo: assertKobo(5000),
      idempotencyKey: idempotencyKey("ledger-hold-basic")
    });

    expect(result).toMatchObject({
      ok: true,
      type: "hold",
      balanceKobo: 12_000,
      heldKobo: 5_000
    });
    expect(result.ok && result.holdId).toBeTruthy();
    expect(await readWallet(walletId)).toEqual({
      balance: "12000",
      held: "5000"
    });
  });

  it("captures a hold by reducing both balance and held funds", async () => {
    const walletId = await createWallet();
    await ledger.creditWallet({
      walletId,
      amountKobo: assertKobo(9000),
      idempotencyKey: idempotencyKey("ledger-capture-fund")
    });
    const hold = await ledger.placeHold({
      walletId,
      amountKobo: assertKobo(3500),
      idempotencyKey: idempotencyKey("ledger-capture-hold")
    });
    if (!hold.ok || !hold.holdId) {
      throw new Error("Hold setup failed.");
    }

    const result = await ledger.captureHold({
      walletId,
      holdId: hold.holdId,
      idempotencyKey: idempotencyKey("ledger-capture-resolution")
    });

    expect(result).toMatchObject({
      ok: true,
      type: "capture",
      amountKobo: 3_500,
      balanceKobo: 5_500,
      heldKobo: 0,
      holdId: hold.holdId
    });
    expect(await readWallet(walletId)).toEqual({
      balance: "5500",
      held: "0"
    });
  });

  it("releases a hold without reducing the wallet balance", async () => {
    const walletId = await createWallet();
    await ledger.creditWallet({
      walletId,
      amountKobo: assertKobo(9000),
      idempotencyKey: idempotencyKey("ledger-release-fund")
    });
    const hold = await ledger.placeHold({
      walletId,
      amountKobo: assertKobo(3500),
      idempotencyKey: idempotencyKey("ledger-release-hold")
    });
    if (!hold.ok || !hold.holdId) {
      throw new Error("Hold setup failed.");
    }

    const result = await ledger.releaseHold({
      walletId,
      holdId: hold.holdId,
      idempotencyKey: idempotencyKey("ledger-release-resolution")
    });

    expect(result).toMatchObject({
      ok: true,
      type: "release",
      amountKobo: 3_500,
      balanceKobo: 9_000,
      heldKobo: 0,
      holdId: hold.holdId
    });
    expect(await readWallet(walletId)).toEqual({
      balance: "9000",
      held: "0"
    });
  });

  it("returns the original result for an identical credit retry", async () => {
    const walletId = await createWallet();
    const input = {
      walletId,
      amountKobo: assertKobo(7500),
      idempotencyKey: idempotencyKey("ledger-credit-retry")
    };

    const first = await ledger.creditWallet(input);
    const retry = await ledger.creditWallet(input);

    expect(first.ok).toBe(true);
    expect(retry).toMatchObject({
      ok: true,
      replayed: true,
      balanceKobo: 7_500
    });
    if (first.ok && retry.ok) {
      expect(retry.ledgerEntryId).toBe(first.ledgerEntryId);
    }
    expect(await readWallet(walletId)).toEqual({
      balance: "7500",
      held: "0"
    });
    expect(await countEntries(walletId)).toBe(1);
  });

  it("rejects reuse of an idempotency key with different operation details", async () => {
    const walletId = await createWallet();
    await ledger.creditWallet({
      walletId,
      amountKobo: assertKobo(1000),
      idempotencyKey: idempotencyKey("ledger-idempotency-conflict")
    });

    await expect(
      ledger.creditWallet({
        walletId,
        amountKobo: assertKobo(2000),
        idempotencyKey: idempotencyKey("ledger-idempotency-conflict")
      })
    ).resolves.toEqual({ ok: false, reason: "idempotency_conflict" });
    expect(await readWallet(walletId)).toEqual({
      balance: "1000",
      held: "0"
    });
    expect(await countEntries(walletId)).toBe(1);
  });

  it("makes concurrent debits safe against overspending", async () => {
    const walletId = await createWallet();
    await ledger.creditWallet({
      walletId,
      amountKobo: assertKobo(10000),
      idempotencyKey: idempotencyKey("ledger-concurrency-fund")
    });

    const results = await Promise.all([
      ledger.debitWallet({
        walletId,
        amountKobo: assertKobo(7000),
        idempotencyKey: idempotencyKey("ledger-concurrency-debit-a")
      }),
      ledger.debitWallet({
        walletId,
        amountKobo: assertKobo(7000),
        idempotencyKey: idempotencyKey("ledger-concurrency-debit-b")
      })
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toHaveLength(1);
    expect(await readWallet(walletId)).toEqual({
      balance: "3000",
      held: "0"
    });
    expect(await countEntries(walletId)).toBe(2);
  });

  it("returns the same hold on an identical hold retry", async () => {
    const walletId = await createWallet();
    await ledger.creditWallet({
      walletId,
      amountKobo: assertKobo(8000),
      idempotencyKey: idempotencyKey("ledger-hold-retry-fund")
    });
    const input = {
      walletId,
      amountKobo: assertKobo(2000),
      idempotencyKey: idempotencyKey("ledger-hold-retry")
    };

    const first = await ledger.placeHold(input);
    const retry = await ledger.placeHold(input);

    expect(first.ok).toBe(true);
    expect(retry).toMatchObject({
      ok: true,
      replayed: true,
      type: "hold",
      heldKobo: 2_000
    });
    if (first.ok && retry.ok) {
      expect(retry.holdId).toBe(first.holdId);
      expect(retry.ledgerEntryId).toBe(first.ledgerEntryId);
    }
    expect(await readWallet(walletId)).toEqual({
      balance: "8000",
      held: "2000"
    });
  });

  it("does not allow a hold to be resolved twice", async () => {
    const walletId = await createWallet();
    await ledger.creditWallet({
      walletId,
      amountKobo: assertKobo(8000),
      idempotencyKey: idempotencyKey("ledger-double-resolution-fund")
    });
    const hold = await ledger.placeHold({
      walletId,
      amountKobo: assertKobo(2000),
      idempotencyKey: idempotencyKey("ledger-double-resolution-hold")
    });
    if (!hold.ok || !hold.holdId) {
      throw new Error("Hold setup failed.");
    }

    const first = await ledger.captureHold({
      walletId,
      holdId: hold.holdId,
      idempotencyKey: idempotencyKey("ledger-double-resolution-capture")
    });
    const second = await ledger.releaseHold({
      walletId,
      holdId: hold.holdId,
      idempotencyKey: idempotencyKey("ledger-double-resolution-release")
    });

    expect(first.ok).toBe(true);
    expect(second).toEqual({
      ok: false,
      reason: "hold_not_active"
    });
    expect(await readWallet(walletId)).toEqual({
      balance: "6000",
      held: "0"
    });
  });

  it("does not resolve a hold through a different wallet", async () => {
    const walletId = await createWallet();
    const otherWalletId = await createWallet();
    await ledger.creditWallet({
      walletId,
      amountKobo: assertKobo(4000),
      idempotencyKey: idempotencyKey("ledger-wrong-wallet-fund")
    });
    const hold = await ledger.placeHold({
      walletId,
      amountKobo: assertKobo(1000),
      idempotencyKey: idempotencyKey("ledger-wrong-wallet-hold")
    });
    if (!hold.ok || !hold.holdId) {
      throw new Error("Hold setup failed.");
    }

    const result = await ledger.captureHold({
      walletId: otherWalletId,
      holdId: hold.holdId,
      idempotencyKey: idempotencyKey("ledger-wrong-wallet-capture")
    });

    expect(result).toEqual({
      ok: false,
      reason: "hold_not_found"
    });
    expect(await readWallet(walletId)).toEqual({
      balance: "4000",
      held: "1000"
    });
    expect(await readWallet(otherWalletId)).toEqual({
      balance: "0",
      held: "0"
    });
  });


  it("rolls back the wallet update when ledger insertion fails", async () => {
    const walletId = await createWallet();
    const functionName = `test_reject_ledger_${TEST_RUN_ID.replaceAll("-", "")}`;
    const triggerName = `test_reject_ledger_${TEST_RUN_ID.replaceAll("-", "")}`;

    await cleanupPool.query(`
      CREATE FUNCTION ${functionName}()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        IF NEW.idempotency_key LIKE '${TEST_RUN_ID}:%' THEN
          RAISE EXCEPTION 'forced ledger insert failure';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await cleanupPool.query(`
      CREATE TRIGGER ${triggerName}
      BEFORE INSERT ON ledger_entries
      FOR EACH ROW
      EXECUTE FUNCTION ${functionName}()
    `);

    try {
      await expect(
        ledger.creditWallet({
          walletId,
          amountKobo: assertKobo(5_000),
          idempotencyKey: idempotencyKey("forced-rollback")
        })
      ).rejects.toThrow();

      expect(await readWallet(walletId)).toEqual({
        balance: "0",
        held: "0"
      });
      expect(await countEntries(walletId)).toBe(0);
    } finally {
      await cleanupPool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON ledger_entries`);
      await cleanupPool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
    }
  });

  it("keeps ledger entries append-only", async () => {
    const walletId = await createWallet();
    const result = await ledger.creditWallet({
      walletId,
      amountKobo: assertKobo(1000),
      idempotencyKey: idempotencyKey("ledger-append-only-check")
    });
    if (!result.ok) {
      throw new Error("Credit setup failed.");
    }

    await expect(
      cleanupPool.query(
        "UPDATE ledger_entries SET amount_kobo = 2 WHERE id = $1",
        [result.ledgerEntryId]
      )
    ).rejects.toThrow();
  });

  it("rejects invalid idempotency keys before writing", async () => {
    const walletId = await createWallet();

    await expect(
      ledger.creditWallet({
        walletId,
        amountKobo: assertKobo(1000),
        idempotencyKey: "   "
      })
    ).rejects.toThrow("Idempotency key must contain between 1 and 200 non-whitespace characters.");

    expect(await readWallet(walletId)).toEqual({
      balance: "0",
      held: "0"
    });
    expect(await countEntries(walletId)).toBe(0);
  });

  it("checks exact persisted snapshots for credit, debit, hold, capture and release", async () => {
    const walletId = await createWallet();
    const cases: Array<{ key: string; type: string; amount: string; balance: string; held: string; holdId: string | null }> = [];
    expect(await readWallet(walletId)).toEqual({ balance: "0", held: "0" });
    const creditKey = idempotencyKey("snapshot-credit");
    await ledger.creditWallet({ walletId, amountKobo: assertKobo(10_000), idempotencyKey: creditKey });
    expect(await readWallet(walletId)).toEqual({ balance: "10000", held: "0" });
    cases.push({ key: creditKey, type: "credit", amount: "10000", balance: "10000", held: "0", holdId: null });
    expect(await readWallet(walletId)).toEqual({ balance: "10000", held: "0" });
    const debitKey = idempotencyKey("snapshot-debit");
    await ledger.debitWallet({ walletId, amountKobo: assertKobo(1_000), idempotencyKey: debitKey });
    expect(await readWallet(walletId)).toEqual({ balance: "9000", held: "0" });
    cases.push({ key: debitKey, type: "debit", amount: "1000", balance: "9000", held: "0", holdId: null });
    expect(await readWallet(walletId)).toEqual({ balance: "9000", held: "0" });
    const holdKey = idempotencyKey("snapshot-hold");
    const hold = await ledger.placeHold({ walletId, amountKobo: assertKobo(2_000), idempotencyKey: holdKey });
    if (!hold.ok || !hold.holdId) throw new Error("Hold setup failed.");
    expect(await readWallet(walletId)).toEqual({ balance: "9000", held: "2000" });
    cases.push({ key: holdKey, type: "hold", amount: "2000", balance: "9000", held: "2000", holdId: hold.holdId });
    expect(await readWallet(walletId)).toEqual({ balance: "9000", held: "2000" });
    const captureKey = idempotencyKey("snapshot-capture");
    await ledger.captureHold({ walletId, holdId: hold.holdId, idempotencyKey: captureKey });
    expect(await readWallet(walletId)).toEqual({ balance: "7000", held: "0" });
    cases.push({ key: captureKey, type: "capture", amount: "2000", balance: "7000", held: "0", holdId: hold.holdId });
    const releaseHold = await ledger.placeHold({ walletId, amountKobo: assertKobo(1_000), idempotencyKey: idempotencyKey("snapshot-release-hold") });
    if (!releaseHold.ok || !releaseHold.holdId) throw new Error("Release hold setup failed.");
    expect(await readWallet(walletId)).toEqual({ balance: "7000", held: "1000" });
    const releaseKey = idempotencyKey("snapshot-release");
    await ledger.releaseHold({ walletId, holdId: releaseHold.holdId, idempotencyKey: releaseKey });
    expect(await readWallet(walletId)).toEqual({ balance: "7000", held: "0" });
    cases.push({ key: releaseKey, type: "release", amount: "1000", balance: "7000", held: "0", holdId: releaseHold.holdId });
    for (const entry of cases) {
      expect(await readLedgerEntry(entry.key)).toEqual({
        type: entry.type, amount_kobo: entry.amount, balance_after_kobo: entry.balance,
        held_after_kobo: entry.held, hold_id: entry.holdId, idempotency_key: entry.key
      });
    }
    expect(await readWallet(walletId)).toEqual({ balance: "7000", held: "0" });
  });

  it("enforces exact available boundaries and prevents held-fund overspending", async () => {
    const walletId = await createWallet();
    await ledger.creditWallet({ walletId, amountKobo: assertKobo(10_000), idempotencyKey: idempotencyKey("boundary-credit") });
    expect((await ledger.debitWallet({ walletId, amountKobo: assertKobo(10_000), idempotencyKey: idempotencyKey("boundary-debit-exact") })).ok).toBe(true);
    expect(await ledger.debitWallet({ walletId, amountKobo: assertKobo(1), idempotencyKey: idempotencyKey("boundary-debit-over") })).toEqual({ ok: false, reason: "insufficient_funds" });
    await ledger.creditWallet({ walletId, amountKobo: assertKobo(10_000), idempotencyKey: idempotencyKey("boundary-credit-again") });
    const hold = await ledger.placeHold({ walletId, amountKobo: assertKobo(6_000), idempotencyKey: idempotencyKey("boundary-hold") });
    expect(hold.ok).toBe(true);
    const entriesBefore = await countEntries(walletId), holdsBefore = await countHolds(walletId);
    expect(await ledger.debitWallet({ walletId, amountKobo: assertKobo(4_001), idempotencyKey: idempotencyKey("boundary-debit-held-over") })).toEqual({ ok: false, reason: "insufficient_funds" });
    expect(await ledger.placeHold({ walletId, amountKobo: assertKobo(4_001), idempotencyKey: idempotencyKey("boundary-hold-over") })).toEqual({ ok: false, reason: "insufficient_funds" });
    expect(await ledger.debitWallet({ walletId, amountKobo: assertKobo(4_000), idempotencyKey: idempotencyKey("boundary-debit-exact-available") })).toMatchObject({ ok: true, balanceKobo: 6_000, heldKobo: 6_000 });
    expect(await readWallet(walletId)).toEqual({ balance: "6000", held: "6000" });
    expect(await countEntries(walletId)).toBe(entriesBefore + 1);
    expect(await countHolds(walletId)).toBe(holdsBefore);

    const exactHoldWallet = await createWallet();
    await ledger.creditWallet({ walletId: exactHoldWallet, amountKobo: assertKobo(10_000), idempotencyKey: idempotencyKey("boundary-exact-hold-fund") });
    const exactHold = await ledger.placeHold({ walletId: exactHoldWallet, amountKobo: assertKobo(10_000), idempotencyKey: idempotencyKey("boundary-hold-exact") });
    expect(exactHold).toMatchObject({ ok: true, balanceKobo: 10_000, heldKobo: 10_000 });
    const exactHoldCount = await countHolds(exactHoldWallet);
    expect(await ledger.placeHold({ walletId: exactHoldWallet, amountKobo: assertKobo(1), idempotencyKey: idempotencyKey("boundary-hold-one-over") })).toEqual({ ok: false, reason: "insufficient_funds" });
    expect(await readWallet(exactHoldWallet)).toEqual({ balance: "10000", held: "10000" });
    expect(await countHolds(exactHoldWallet)).toBe(exactHoldCount);
  });

  it("returns hold_not_found for missing holds and hold_not_active for every invalid resolution ordering", async () => {
    const walletId = await createWallet();
    expect(await ledger.captureHold({ walletId, holdId: randomUUID(), idempotencyKey: idempotencyKey("missing-capture") })).toEqual({ ok: false, reason: "hold_not_found" });
    expect(await ledger.releaseHold({ walletId, holdId: randomUUID(), idempotencyKey: idempotencyKey("missing-release") })).toEqual({ ok: false, reason: "hold_not_found" });
    await ledger.creditWallet({ walletId, amountKobo: assertKobo(8_000), idempotencyKey: idempotencyKey("ordering-fund") });
    const a = await ledger.placeHold({ walletId, amountKobo: assertKobo(1_000), idempotencyKey: idempotencyKey("ordering-a") });
    const b = await ledger.placeHold({ walletId, amountKobo: assertKobo(1_000), idempotencyKey: idempotencyKey("ordering-b") });
    if (!a.ok || !a.holdId || !b.ok || !b.holdId) throw new Error("Hold setup failed.");
    await ledger.captureHold({ walletId, holdId: a.holdId, idempotencyKey: idempotencyKey("ordering-capture-a") });
    await ledger.releaseHold({ walletId, holdId: b.holdId, idempotencyKey: idempotencyKey("ordering-release-b") });
    const before = await readWallet(walletId);
    const results = await Promise.all([
      ledger.captureHold({ walletId, holdId: a.holdId, idempotencyKey: idempotencyKey("ordering-capture-again") }),
      ledger.releaseHold({ walletId, holdId: b.holdId, idempotencyKey: idempotencyKey("ordering-release-again") }),
      ledger.captureHold({ walletId, holdId: b.holdId, idempotencyKey: idempotencyKey("ordering-capture-released") }),
      ledger.releaseHold({ walletId, holdId: a.holdId, idempotencyKey: idempotencyKey("ordering-release-captured") })
    ]);
    for (const result of results) expect(result).toEqual({ ok: false, reason: "hold_not_active" });
    expect(await readWallet(walletId)).toEqual(before);
  });

  it("replays capture and release and returns typed conflicts for every mismatch", async () => {
    const walletId = await createWallet(), otherWalletId = await createWallet();
    await ledger.creditWallet({ walletId, amountKobo: assertKobo(5_000), idempotencyKey: idempotencyKey("replay-fund") });
    const a = await ledger.placeHold({ walletId, amountKobo: assertKobo(500), idempotencyKey: idempotencyKey("replay-a") });
    const b = await ledger.placeHold({ walletId, amountKobo: assertKobo(500), idempotencyKey: idempotencyKey("replay-b") });
    if (!a.ok || !a.holdId || !b.ok || !b.holdId) throw new Error("Hold setup failed.");
    const ci = { walletId, holdId: a.holdId, idempotencyKey: idempotencyKey("capture-replay") };
    const ri = { walletId, holdId: b.holdId, idempotencyKey: idempotencyKey("release-replay") };
    const c1 = await ledger.captureHold(ci), r1 = await ledger.releaseHold(ri);
    const c2 = await ledger.captureHold(ci), r2 = await ledger.releaseHold(ri);
    expect(c2).toMatchObject({ ok: true, replayed: true });
    expect(r2).toMatchObject({ ok: true, replayed: true });
    if (c1.ok && c2.ok) expect(c2.ledgerEntryId).toBe(c1.ledgerEntryId);
    if (r1.ok && r2.ok) expect(r2.ledgerEntryId).toBe(r1.ledgerEntryId);
    const amountKey = idempotencyKey("conflict-amount");
    await ledger.creditWallet({ walletId, amountKobo: assertKobo(10), idempotencyKey: amountKey });
    expect(await ledger.creditWallet({ walletId, amountKobo: assertKobo(11), idempotencyKey: amountKey })).toEqual({ ok: false, reason: "idempotency_conflict" });
    const walletKey = idempotencyKey("conflict-wallet");
    await ledger.creditWallet({ walletId, amountKobo: assertKobo(10), idempotencyKey: walletKey });
    expect(await ledger.creditWallet({ walletId: otherWalletId, amountKobo: assertKobo(10), idempotencyKey: walletKey })).toEqual({ ok: false, reason: "idempotency_conflict" });
    const typeKey = idempotencyKey("conflict-type");
    await ledger.creditWallet({ walletId, amountKobo: assertKobo(10), idempotencyKey: typeKey });
    expect(await ledger.debitWallet({ walletId, amountKobo: assertKobo(10), idempotencyKey: typeKey })).toEqual({ ok: false, reason: "idempotency_conflict" });
    const c = await ledger.placeHold({ walletId, amountKobo: assertKobo(300), idempotencyKey: idempotencyKey("conflict-c") });
    const d = await ledger.placeHold({ walletId, amountKobo: assertKobo(300), idempotencyKey: idempotencyKey("conflict-d") });
    if (!c.ok || !c.holdId || !d.ok || !d.holdId) throw new Error("Conflict hold setup failed.");
    const holdKey = idempotencyKey("conflict-hold");
    await ledger.captureHold({ walletId, holdId: c.holdId, idempotencyKey: holdKey });
    expect(await ledger.captureHold({ walletId, holdId: d.holdId, idempotencyKey: holdKey })).toEqual({ ok: false, reason: "idempotency_conflict" });
  });

  it("keeps an outer transaction usable after business failure and rolls back its nested ledger writes with the outer transaction", async () => {
    const walletId = await createWallet();
    await database.db.transaction(async (outer) => {
      const nested = createLedgerService({ db: outer });
      expect(await nested.debitWallet({ walletId, amountKobo: assertKobo(1), idempotencyKey: idempotencyKey("outer-failure") })).toEqual({ ok: false, reason: "insufficient_funds" });
      expect((await nested.creditWallet({ walletId, amountKobo: assertKobo(2_000), idempotencyKey: idempotencyKey("outer-usable") })).ok).toBe(true);
    });
    expect(await readWallet(walletId)).toEqual({ balance: "2000", held: "0" });
    expect(await countEntries(walletId)).toBe(1);

    const rollbackWallet = await createWallet();
    const marker = new Error("outer rollback marker");
    await expect(database.db.transaction(async (outer) => {
      const nested = createLedgerService({ db: outer });
      await nested.creditWallet({ walletId: rollbackWallet, amountKobo: assertKobo(3_000), idempotencyKey: idempotencyKey("outer-rollback-credit") });
      const hold = await nested.placeHold({ walletId: rollbackWallet, amountKobo: assertKobo(1_000), idempotencyKey: idempotencyKey("outer-rollback-hold") });
      expect(hold.ok).toBe(true);
      throw marker;
    })).rejects.toBe(marker);
    expect(await readWallet(rollbackWallet)).toEqual({ balance: "0", held: "0" });
    expect(await countEntries(rollbackWallet)).toBe(0);
    expect(await countHolds(rollbackWallet)).toBe(0);
  });

});
