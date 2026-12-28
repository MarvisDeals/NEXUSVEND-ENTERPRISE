-- ============================================================
-- NEXUSVEND ENTERPRISE
-- SECTION 4, PART 2: LEDGER DATABASE HARDENING
-- PostgreSQL 14+
--
-- Adds deterministic per-wallet ledger ordering and protects
-- wallet hold lifecycle transitions.
--
-- Never edit 001_initial.sql or 002_auth.sql.
-- ============================================================

-- ============================================================
-- LEDGER SEQUENCE
-- ============================================================

-- created_at uses now(), which is the transaction-start
-- timestamp. Multiple transactions can therefore have equal
-- timestamps. seq supplies a database-generated insertion
-- ordering value for each wallet's ledger entries.

ALTER TABLE ledger_entries
    ADD COLUMN seq BIGINT GENERATED ALWAYS AS IDENTITY;

CREATE UNIQUE INDEX ledger_entries_wallet_seq_idx
    ON ledger_entries(wallet_id, seq);

COMMENT ON COLUMN ledger_entries.seq IS
    'Database-generated ordering value. Use this for per-wallet ledger ordering; created_at is a transaction-start timestamp and is not a reliable ordering key across transactions.';

-- ============================================================
-- ONE HOLD ENTRY PER HOLD
-- ============================================================

CREATE UNIQUE INDEX ledger_entries_one_hold_per_hold_idx
    ON ledger_entries(hold_id)
    WHERE type = 'hold';

-- ============================================================
-- ONE RESOLUTION ENTRY PER HOLD
-- A hold can be captured OR released, never both.
-- ============================================================

CREATE UNIQUE INDEX ledger_entries_one_resolution_per_hold_idx
    ON ledger_entries(hold_id)
    WHERE type IN ('capture', 'release');

-- ============================================================
-- WALLET HOLD IMMUTABILITY AND LIFECYCLE
-- ============================================================

CREATE OR REPLACE FUNCTION protect_wallet_hold_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD.wallet_id IS DISTINCT FROM NEW.wallet_id THEN
        RAISE EXCEPTION 'wallet_holds.wallet_id is immutable';
    END IF;

    IF OLD.amount_kobo IS DISTINCT FROM NEW.amount_kobo THEN
        RAISE EXCEPTION 'wallet_holds.amount_kobo is immutable';
    END IF;

    IF OLD.idempotency_key IS DISTINCT FROM NEW.idempotency_key THEN
        RAISE EXCEPTION 'wallet_holds.idempotency_key is immutable';
    END IF;

    IF OLD.created_at IS DISTINCT FROM NEW.created_at THEN
        RAISE EXCEPTION 'wallet_holds.created_at is immutable';
    END IF;

    IF OLD.status <> 'active'
       OR NEW.status NOT IN ('captured', 'released') THEN
        RAISE EXCEPTION
            'wallet hold must transition from active to captured or released';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER wallet_holds_protect_update
BEFORE UPDATE
ON wallet_holds
FOR EACH ROW
EXECUTE FUNCTION protect_wallet_hold_update();

-- ============================================================
-- WALLET HOLD DELETE / TRUNCATE PROTECTION
-- ============================================================

CREATE OR REPLACE FUNCTION prevent_wallet_holds_removal()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'wallet_holds cannot be deleted or truncated';
END;
$$;

CREATE TRIGGER wallet_holds_prevent_delete
BEFORE DELETE
ON wallet_holds
FOR EACH ROW
EXECUTE FUNCTION prevent_wallet_holds_removal();

CREATE TRIGGER wallet_holds_prevent_truncate
BEFORE TRUNCATE
ON wallet_holds
FOR EACH STATEMENT
EXECUTE FUNCTION prevent_wallet_holds_removal();

-- ============================================================
-- END OF LEDGER HARDENING MIGRATION
-- ============================================================
