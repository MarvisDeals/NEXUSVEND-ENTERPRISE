
-- ============================================================
-- NEXUSVEND ENTERPRISE
-- SECTION 3: AUTHENTICATION TABLES
-- PostgreSQL 14+
--
-- Adds OTP challenges and absolute-expiry sessions.
-- Never edit 001_initial.sql.
-- ============================================================

-- ============================================================
-- OTP CHALLENGES
-- ============================================================

CREATE TABLE otp_challenges (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    phone TEXT NOT NULL,

    code_hash TEXT NOT NULL,

    ip_hash TEXT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    expires_at TIMESTAMPTZ NOT NULL,

    attempts INTEGER NOT NULL DEFAULT 0,

    max_attempts INTEGER NOT NULL DEFAULT 5,

    consumed_at TIMESTAMPTZ NULL,

    CONSTRAINT otp_challenges_phone_e164_check
        CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),

    CONSTRAINT otp_challenges_code_hash_check
        CHECK (code_hash ~ '^[0-9a-f]{64}$'),

    CONSTRAINT otp_challenges_ip_hash_check
        CHECK (
            ip_hash IS NULL
            OR ip_hash ~ '^[0-9a-f]{64}$'
        ),

    CONSTRAINT otp_challenges_expiry_check
        CHECK (expires_at > created_at),

    CONSTRAINT otp_challenges_attempts_nonnegative_check
        CHECK (attempts >= 0),

    CONSTRAINT otp_challenges_max_attempts_positive_check
        CHECK (max_attempts > 0),

    CONSTRAINT otp_challenges_attempts_limit_check
        CHECK (attempts <= max_attempts)
);

CREATE INDEX otp_challenges_phone_created_at_idx
    ON otp_challenges(phone, created_at DESC);

CREATE INDEX otp_challenges_ip_hash_created_at_idx
    ON otp_challenges(ip_hash, created_at DESC)
    WHERE ip_hash IS NOT NULL;

-- ============================================================
-- SESSIONS
-- ============================================================

CREATE TABLE sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES users(id)
        ON DELETE RESTRICT,

    token_hash TEXT NOT NULL UNIQUE,

    client_type TEXT NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    expires_at TIMESTAMPTZ NOT NULL,

    revoked_at TIMESTAMPTZ NULL,

    CONSTRAINT sessions_token_hash_check
        CHECK (token_hash ~ '^[0-9a-f]{64}$'),

    CONSTRAINT sessions_client_type_check
        CHECK (client_type IN ('web', 'mobile')),

    CONSTRAINT sessions_expiry_check
        CHECK (expires_at > created_at)
);

CREATE INDEX sessions_user_id_idx
    ON sessions(user_id);

-- ============================================================
-- ROW LEVEL SECURITY
-- ZERO POLICIES ARE CREATED.
-- ============================================================

ALTER TABLE otp_challenges ENABLE ROW LEVEL SECURITY;

ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- END OF AUTHENTICATION MIGRATION
-- ============================================================
