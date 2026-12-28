import {
  describe,
  expect,
  it
} from "vitest";

import {
  applyCapture,
  applyCredit,
  applyDebit,
  applyHold,
  applyRelease,
  availableKobo
} from "./ledger-rules.js";

import {
  assertKobo,
  KoboError
} from "./money.js";

import type {
  Kobo
} from "./money.js";

import type {
  WalletState
} from "./ledger-rules.js";

function state(
  balanceKobo: number,
  heldKobo = 0
): WalletState {
  return {
    balanceKobo: assertKobo(balanceKobo),
    heldKobo: assertKobo(heldKobo)
  };
}

function expectInvariants(wallet: WalletState): void {
  expect(Number.isSafeInteger(wallet.balanceKobo)).toBe(true);
  expect(Number.isSafeInteger(wallet.heldKobo)).toBe(true);
  expect(wallet.balanceKobo).toBeGreaterThanOrEqual(0);
  expect(wallet.heldKobo).toBeGreaterThanOrEqual(0);
  expect(wallet.heldKobo).toBeLessThanOrEqual(wallet.balanceKobo);
  expect(wallet.balanceKobo).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
}

describe("availableKobo", () => {
  it("returns balance less held funds", () => {
    expect(availableKobo(state(1000, 250))).toBe(750);
  });

  it("returns zero when all funds are held", () => {
    expect(availableKobo(state(1000, 1000))).toBe(0);
  });

  it("rejects an invalid wallet state", () => {
    expect(() => availableKobo({
      balanceKobo: assertKobo(100),
      heldKobo: assertKobo(101)
    })).toThrow(KoboError);
  });
});

describe("applyCredit", () => {
  it("increases balance without changing held funds", () => {
    const result = applyCredit(state(1000, 300), assertKobo(200));

    expect(result).toEqual({
      ok: true,
      next: state(1200, 300)
    });
  });

  it("allows a credit that reaches the safe integer ceiling", () => {
    const result = applyCredit(
      state(Number.MAX_SAFE_INTEGER - 1),
      assertKobo(1)
    );

    expect(result).toEqual({
      ok: true,
      next: state(Number.MAX_SAFE_INTEGER)
    });
  });

  it("fails when a credit exceeds the safe integer ceiling", () => {
    expect(
      applyCredit(
        state(Number.MAX_SAFE_INTEGER),
        assertKobo(1)
      )
    ).toEqual({
      ok: false,
      reason: "balance_limit_exceeded"
    });
  });

  it("throws for zero, negative, fractional and unsafe amounts", () => {
    for (const amount of [
      0,
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER + 1
    ]) {
      expect(() =>
        applyCredit(state(100), amount as Kobo)
      ).toThrow(KoboError);
    }
  });
});

describe("applyDebit", () => {
  it("decreases balance and leaves held funds unchanged", () => {
    const result = applyDebit(state(1000, 300), assertKobo(200));

    expect(result).toEqual({
      ok: true,
      next: state(800, 300)
    });
  });

  it("allows a debit exactly equal to available funds", () => {
    expect(
      applyDebit(state(1000, 300), assertKobo(700))
    ).toEqual({
      ok: true,
      next: state(300, 300)
    });
  });

  it("rejects a debit one kobo above available funds", () => {
    expect(
      applyDebit(state(1000, 300), assertKobo(701))
    ).toEqual({
      ok: false,
      reason: "insufficient_funds"
    });
  });

  it("rejects a debit when available funds are zero", () => {
    expect(
      applyDebit(state(1000, 1000), assertKobo(1))
    ).toEqual({
      ok: false,
      reason: "insufficient_funds"
    });
  });

  it("throws for non-positive or invalid amounts", () => {
    for (const amount of [0, -1, 1.25, Number.NaN]) {
      expect(() =>
        applyDebit(state(100), amount as Kobo)
      ).toThrow(KoboError);
    }
  });
});

describe("applyHold", () => {
  it("increases held funds without changing balance", () => {
    expect(
      applyHold(state(1000, 200), assertKobo(300))
    ).toEqual({
      ok: true,
      next: state(1000, 500)
    });
  });

  it("allows a hold exactly equal to available funds", () => {
    expect(
      applyHold(state(1000, 300), assertKobo(700))
    ).toEqual({
      ok: true,
      next: state(1000, 1000)
    });
  });

  it("rejects a hold one kobo above available funds", () => {
    expect(
      applyHold(state(1000, 300), assertKobo(701))
    ).toEqual({
      ok: false,
      reason: "insufficient_funds"
    });
  });

  it("rejects a hold when available funds are zero", () => {
    expect(
      applyHold(state(0), assertKobo(1))
    ).toEqual({
      ok: false,
      reason: "insufficient_funds"
    });
  });

  it("throws for zero and negative amounts", () => {
    expect(() => applyHold(state(100), assertKobo(0))).toThrow(KoboError);
    expect(() => applyHold(state(100), -1 as Kobo)).toThrow(KoboError);
  });
});

describe("applyCapture", () => {
  it("reduces balance and held funds by the captured amount", () => {
    expect(
      applyCapture(state(1000, 400), assertKobo(250))
    ).toEqual({
      ok: true,
      next: state(750, 150)
    });
  });

  it("allows capture of all held funds", () => {
    expect(
      applyCapture(state(1000, 1000), assertKobo(1000))
    ).toEqual({
      ok: true,
      next: state(0, 0)
    });
  });

  it("rejects capture that would underflow held funds", () => {
    expect(
      applyCapture(state(1000, 100), assertKobo(101))
    ).toEqual({
      ok: false,
      reason: "insufficient_held_funds"
    });
  });

  it("throws for zero and negative amounts", () => {
    expect(() => applyCapture(state(100, 10), assertKobo(0))).toThrow(KoboError);
    expect(() => applyCapture(state(100, 10), -1 as Kobo)).toThrow(KoboError);
  });
});

describe("applyRelease", () => {
  it("reduces held funds without changing balance", () => {
    expect(
      applyRelease(state(1000, 400), assertKobo(250))
    ).toEqual({
      ok: true,
      next: state(1000, 150)
    });
  });

  it("allows release of all held funds", () => {
    expect(
      applyRelease(state(1000, 1000), assertKobo(1000))
    ).toEqual({
      ok: true,
      next: state(1000, 0)
    });
  });

  it("rejects release that would underflow held funds", () => {
    expect(
      applyRelease(state(1000, 100), assertKobo(101))
    ).toEqual({
      ok: false,
      reason: "insufficient_held_funds"
    });
  });

  it("throws for zero and negative amounts", () => {
    expect(() => applyRelease(state(100, 10), assertKobo(0))).toThrow(KoboError);
    expect(() => applyRelease(state(100, 10), -1 as Kobo)).toThrow(KoboError);
  });
});

describe("ledger rules randomized invariants", () => {
  it("preserves wallet and accounting invariants over 1,500 seeded operations", () => {
    let randomState = 0x5eed1234;

    function random(): number {
      randomState ^= randomState << 13;
      randomState ^= randomState >>> 17;
      randomState ^= randomState << 5;
      return randomState >>> 0;
    }

    let wallet = state(10_000);
    let credits = 0;
    let debits = 0;
    let holds = 0;
    let captures = 0;
    let releases = 0;

    for (let step = 0; step < 1_500; step += 1) {
      const operation = random() % 5;
      const available = availableKobo(wallet);
      const held = wallet.heldKobo;
      const candidate = (random() % 2_000) + 1;

      let result;

      if (operation === 0) {
        result = applyCredit(wallet, assertKobo(candidate));
        if (result.ok) credits += candidate;
      } else if (operation === 1) {
        result = applyDebit(wallet, assertKobo(candidate));
        if (result.ok) debits += candidate;
      } else if (operation === 2) {
        result = applyHold(wallet, assertKobo(candidate));
        if (result.ok) holds += candidate;
      } else if (operation === 3) {
        const amount = held > 0
          ? (random() % held) + 1
          : candidate;
        result = applyCapture(wallet, assertKobo(amount));
        if (result.ok) captures += amount;
      } else {
        const amount = held > 0
          ? (random() % held) + 1
          : candidate;
        result = applyRelease(wallet, assertKobo(amount));
        if (result.ok) releases += amount;
      }

      if (result.ok) {
        wallet = result.next;
      }

      expectInvariants(wallet);
      expect(wallet.balanceKobo).toBe(10_000 + credits - debits - captures);
      expect(wallet.heldKobo).toBe(holds - captures - releases);
      expect(availableKobo(wallet)).toBe(
        wallet.balanceKobo - wallet.heldKobo
      );
      expect(available).toBeGreaterThanOrEqual(0);
    }
  });
});
