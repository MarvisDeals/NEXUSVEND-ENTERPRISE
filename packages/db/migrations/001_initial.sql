
-- ============================================================
-- NEXUSVEND ENTERPRISE
-- SECTION 2: INITIAL DATABASE MIGRATION
-- PostgreSQL 14+
--
-- This file is authoritative for the initial SQL schema.
-- Never edit an already-applied migration.
-- Future schema changes use new numbered migration files.
-- ============================================================

-- ============================================================
-- USERS
-- ============================================================

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    phone TEXT NOT NULL UNIQUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT users_phone_e164_check
        CHECK (phone ~ '^\+[1-9][0-9]{7,14}$')
);

-- ============================================================
-- WALLETS
-- ============================================================

CREATE TABLE wallets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL UNIQUE
        REFERENCES users(id)
        ON DELETE RESTRICT,

    currency TEXT NOT NULL DEFAULT 'NGN',

    balance_kobo BIGINT NOT NULL DEFAULT 0,

    held_kobo BIGINT NOT NULL DEFAULT 0,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT wallets_currency_check
        CHECK (currency = 'NGN'),

    CONSTRAINT wallets_balance_kobo_range_check
        CHECK (
            balance_kobo >= 0
            AND balance_kobo <= 9007199254740991
        ),

    CONSTRAINT wallets_held_kobo_range_check
        CHECK (
            held_kobo >= 0
            AND held_kobo <= balance_kobo
        )
);

-- ============================================================
-- WALLET HOLDS
-- ============================================================

CREATE TABLE wallet_holds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    wallet_id UUID NOT NULL
        REFERENCES wallets(id)
        ON DELETE RESTRICT,

    amount_kobo BIGINT NOT NULL,

    status TEXT NOT NULL DEFAULT 'active',

    idempotency_key TEXT NOT NULL UNIQUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    resolved_at TIMESTAMPTZ NULL,

    CONSTRAINT wallet_holds_amount_range_check
        CHECK (
            amount_kobo > 0
            AND amount_kobo <= 9007199254740991
        ),

    CONSTRAINT wallet_holds_status_check
        CHECK (
            status IN ('active', 'captured', 'released')
        ),

    CONSTRAINT wallet_holds_idempotency_key_length_check
        CHECK (
            char_length(idempotency_key) BETWEEN 1 AND 200
        ),

    CONSTRAINT wallet_holds_resolution_check
        CHECK (
            (
                status = 'active'
                AND resolved_at IS NULL
            )
            OR
            (
                status IN ('captured', 'released')
                AND resolved_at IS NOT NULL
            )
        )
);

CREATE INDEX wallet_holds_wallet_id_idx
    ON wallet_holds(wallet_id);

-- ============================================================
-- LEDGER ENTRIES
-- ============================================================

CREATE TABLE ledger_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    wallet_id UUID NOT NULL
        REFERENCES wallets(id)
        ON DELETE RESTRICT,

    type TEXT NOT NULL,

    amount_kobo BIGINT NOT NULL,

    balance_after_kobo BIGINT NOT NULL,

    held_after_kobo BIGINT NOT NULL,

    hold_id UUID NULL
        REFERENCES wallet_holds(id)
        ON DELETE RESTRICT,

    idempotency_key TEXT NOT NULL UNIQUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT ledger_entries_type_check
        CHECK (
            type IN (
                'credit',
                'debit',
                'hold',
                'capture',
                'release'
            )
        ),

    CONSTRAINT ledger_entries_amount_range_check
        CHECK (
            amount_kobo > 0
            AND amount_kobo <= 9007199254740991
        ),

    CONSTRAINT ledger_entries_balance_range_check
        CHECK (
            balance_after_kobo >= 0
            AND balance_after_kobo <= 9007199254740991
        ),

    CONSTRAINT ledger_entries_held_range_check
        CHECK (
            held_after_kobo >= 0
            AND held_after_kobo <= balance_after_kobo
        ),

    CONSTRAINT ledger_entries_hold_reference_check
        CHECK (
            (
                type IN ('hold', 'capture', 'release')
                AND hold_id IS NOT NULL
            )
            OR
            (
                type IN ('credit', 'debit')
                AND hold_id IS NULL
            )
        ),

    CONSTRAINT ledger_entries_idempotency_key_length_check
        CHECK (
            char_length(idempotency_key) BETWEEN 1 AND 200
        )
);

CREATE INDEX ledger_entries_wallet_created_at_idx
    ON ledger_entries(wallet_id, created_at);

CREATE INDEX ledger_entries_hold_id_idx
    ON ledger_entries(hold_id);

-- ============================================================
-- APPEND-ONLY LEDGER ENFORCEMENT
-- ============================================================

CREATE OR REPLACE FUNCTION prevent_ledger_entries_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'ledger_entries is append-only';
END;
$$;

CREATE TRIGGER ledger_entries_prevent_update_delete
BEFORE UPDATE OR DELETE
ON ledger_entries
FOR EACH ROW
EXECUTE FUNCTION prevent_ledger_entries_mutation();

CREATE TRIGGER ledger_entries_prevent_truncate
BEFORE TRUNCATE
ON ledger_entries
FOR EACH STATEMENT
EXECUTE FUNCTION prevent_ledger_entries_mutation();

-- ============================================================
-- ROW LEVEL SECURITY
-- ZERO POLICIES ARE CREATED.
-- ============================================================

ALTER TABLE users ENABLE ROW LEVEL SECURITY;

ALTER TABLE wallets ENABLE ROW LEVEL SECURITY;

ALTER TABLE wallet_holds ENABLE ROW LEVEL SECURITY;

ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;

-- schema_migrations is created and protected by the
-- migration runner itself.

-- ============================================================
-- END OF INITIAL MIGRATION
-- ============================================================
