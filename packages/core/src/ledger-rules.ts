import {
  addKobo,
  assertKobo,
  KoboError,
  subKobo
} from "./money.js";

import type {
  Kobo
} from "./money.js";

export interface WalletState {
  balanceKobo: Kobo;
  heldKobo: Kobo;
}

export type LedgerRuleFailureReason =
  | "insufficient_funds"
  | "insufficient_held_funds"
  | "balance_limit_exceeded";

export type LedgerRuleResult =
  | {
      ok: true;
      next: WalletState;
    }
  | {
      ok: false;
      reason: LedgerRuleFailureReason;
    };

function validateState(state: WalletState): WalletState {
  const balanceKobo = assertKobo(state.balanceKobo);
  const heldKobo = assertKobo(state.heldKobo);

  if (heldKobo > balanceKobo) {
    throw new KoboError(
      "Wallet held funds cannot exceed its balance."
    );
  }

  return {
    balanceKobo,
    heldKobo
  };
}

function validatePositiveAmount(amount: Kobo): Kobo {
  const validAmount = assertKobo(amount);

  if (validAmount === 0) {
    throw new KoboError(
      "Ledger operation amount must be a positive safe integer."
    );
  }

  return validAmount;
}

export function availableKobo(state: WalletState): Kobo {
  const validState = validateState(state);

  return subKobo(
    validState.balanceKobo,
    validState.heldKobo
  );
}

export function applyCredit(
  state: WalletState,
  amount: Kobo
): LedgerRuleResult {
  const validState = validateState(state);
  const validAmount = validatePositiveAmount(amount);
  const nextBalance = validState.balanceKobo + validAmount;

  if (!Number.isSafeInteger(nextBalance)) {
    return {
      ok: false,
      reason: "balance_limit_exceeded"
    };
  }

  return {
    ok: true,
    next: {
      balanceKobo: addKobo(
        validState.balanceKobo,
        validAmount
      ),
      heldKobo: validState.heldKobo
    }
  };
}

export function applyDebit(
  state: WalletState,
  amount: Kobo
): LedgerRuleResult {
  const validState = validateState(state);
  const validAmount = validatePositiveAmount(amount);

  if (validAmount > availableKobo(validState)) {
    return {
      ok: false,
      reason: "insufficient_funds"
    };
  }

  return {
    ok: true,
    next: {
      balanceKobo: subKobo(
        validState.balanceKobo,
        validAmount
      ),
      heldKobo: validState.heldKobo
    }
  };
}

export function applyHold(
  state: WalletState,
  amount: Kobo
): LedgerRuleResult {
  const validState = validateState(state);
  const validAmount = validatePositiveAmount(amount);

  if (validAmount > availableKobo(validState)) {
    return {
      ok: false,
      reason: "insufficient_funds"
    };
  }

  return {
    ok: true,
    next: {
      balanceKobo: validState.balanceKobo,
      heldKobo: addKobo(
        validState.heldKobo,
        validAmount
      )
    }
  };
}

export function applyCapture(
  state: WalletState,
  holdAmount: Kobo
): LedgerRuleResult {
  const validState = validateState(state);
  const validAmount = validatePositiveAmount(holdAmount);

  if (validAmount > validState.heldKobo) {
    return {
      ok: false,
      reason: "insufficient_held_funds"
    };
  }

  return {
    ok: true,
    next: {
      balanceKobo: subKobo(
        validState.balanceKobo,
        validAmount
      ),
      heldKobo: subKobo(
        validState.heldKobo,
        validAmount
      )
    }
  };
}

export function applyRelease(
  state: WalletState,
  holdAmount: Kobo
): LedgerRuleResult {
  const validState = validateState(state);
  const validAmount = validatePositiveAmount(holdAmount);

  if (validAmount > validState.heldKobo) {
    return {
      ok: false,
      reason: "insufficient_held_funds"
    };
  }

  return {
    ok: true,
    next: {
      balanceKobo: validState.balanceKobo,
      heldKobo: subKobo(
        validState.heldKobo,
        validAmount
      )
    }
  };
}
