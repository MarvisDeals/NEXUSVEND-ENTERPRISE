-- Paystack money-in matching and webhook audit.
-- Do not edit this migration after it has been applied to any database.

CREATE TABLE paystack_virtual_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  customer_code text,
  account_number text,
  currency text NOT NULL DEFAULT 'NGN',
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT paystack_virtual_accounts_user_id_key UNIQUE (user_id),
  CONSTRAINT paystack_virtual_accounts_customer_code_key UNIQUE (customer_code),
  CONSTRAINT paystack_virtual_accounts_account_number_key UNIQUE (account_number),
  CONSTRAINT paystack_virtual_accounts_currency_check CHECK (currency = 'NGN'),
  CONSTRAINT paystack_virtual_accounts_status_check
    CHECK (status IN ('pending', 'active', 'failed', 'disabled')),
  CONSTRAINT paystack_virtual_accounts_customer_code_nonempty_check
    CHECK (customer_code IS NULL OR length(btrim(customer_code)) > 0),
  CONSTRAINT paystack_virtual_accounts_account_number_check
    CHECK (account_number IS NULL OR account_number ~ '^[0-9]{8,20}$'),
  CONSTRAINT paystack_virtual_accounts_active_account_number_check
    CHECK (status <> 'active' OR account_number IS NOT NULL)
);

CREATE TABLE paystack_webhook_events (
  reference text PRIMARY KEY,
  event_type text NOT NULL,
  body_sha256 text NOT NULL,
  webhook_amount_kobo bigint,
  verified_amount_kobo bigint,
  fees_kobo bigint,
  currency text,
  virtual_account_id uuid REFERENCES paystack_virtual_accounts(id) ON DELETE RESTRICT,
  wallet_id uuid REFERENCES wallets(id) ON DELETE RESTRICT,
  ledger_entry_id uuid REFERENCES ledger_entries(id) ON DELETE RESTRICT,
  outcome text NOT NULL,
  review_reason text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT paystack_webhook_events_outcome_check
    CHECK (outcome IN ('credited', 'unmatched', 'rejected', 'needs_review')),
  CONSTRAINT paystack_webhook_events_body_sha256_check
    CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT paystack_webhook_events_amounts_check
    CHECK (
      (webhook_amount_kobo IS NULL OR webhook_amount_kobo > 0) AND
      (verified_amount_kobo IS NULL OR verified_amount_kobo > 0) AND
      (fees_kobo IS NULL OR fees_kobo >= 0)
    ),
  CONSTRAINT paystack_webhook_events_credited_fields_check
    CHECK (
      outcome <> 'credited' OR
      (wallet_id IS NOT NULL AND ledger_entry_id IS NOT NULL AND verified_amount_kobo IS NOT NULL)
    )
);

CREATE INDEX paystack_webhook_events_outcome_received_idx
  ON paystack_webhook_events (outcome, received_at);

CREATE INDEX paystack_virtual_accounts_status_idx
  ON paystack_virtual_accounts (status);
)
  ,CONSTRAINT paystack_virtual_accounts_active_account_number_check
    CHECK (status <> 'active' OR account_number IS NOT NULL)
);

CREATE TABLE paystack_webhook_events (
  reference text PRIMARY KEY,
  event_type text NOT NULL,
  body_sha256 text NOT NULL,
  webhook_amount_kobo bigint,
  verified_amount_kobo bigint,
  fees_kobo bigint,
  currency text,
  virtual_account_id uuid REFERENCES paystack_virtual_accounts(id) ON DELETE RESTRICT,
  wallet_id uuid REFERENCES wallets(id) ON DELETE RESTRICT,
  ledger_entry_id uuid REFERENCES ledger_entries(id) ON DELETE RESTRICT,
  outcome text NOT NULL,
  review_reason text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT paystack_webhook_events_outcome_check
    CHECK (outcome IN ('credited', 'unmatched', 'rejected', 'needs_review')),
  CONSTRAINT paystack_webhook_events_body_sha256_check
    CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT paystack_webhook_events_amounts_check
    CHECK (
      (webhook_amount_kobo IS NULL OR webhook_amount_kobo > 0) AND
      (verified_amount_kobo IS NULL OR verified_amount_kobo > 0) AND
      (fees_kobo IS NULL OR fees_kobo >= 0)
    ),
  CONSTRAINT paystack_webhook_events_credited_fields_check
    CHECK (
      outcome <> 'credited' OR
      (wallet_id IS NOT NULL AND ledger_entry_id IS NOT NULL AND verified_amount_kobo IS NOT NULL)
    )
);

CREATE INDEX paystack_webhook_events_outcome_received_idx
  ON paystack_webhook_events (outcome, received_at);

CREATE INDEX paystack_virtual_accounts_status_idx
  ON paystack_virtual_accounts (status);
),
  CONSTRAINT paystack_virtual_accounts_active_account_number_check
    CHECK (status <> 'active' OR account_number IS NOT NULL)

CREATE TABLE paystack_webhook_events (
  reference text PRIMARY KEY,
  event_type text NOT NULL,
  body_sha256 text NOT NULL,
  webhook_amount_kobo bigint,
  verified_amount_kobo bigint,
  fees_kobo bigint,
  currency text,
  virtual_account_id uuid REFERENCES paystack_virtual_accounts(id) ON DELETE RESTRICT,
  wallet_id uuid REFERENCES wallets(id) ON DELETE RESTRICT,
  ledger_entry_id uuid REFERENCES ledger_entries(id) ON DELETE RESTRICT,
  outcome text NOT NULL,
  review_reason text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT paystack_webhook_events_outcome_check
    CHECK (outcome IN ('credited', 'unmatched', 'rejected', 'needs_review')),
  CONSTRAINT paystack_webhook_events_body_sha256_check
    CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT paystack_webhook_events_amounts_check
    CHECK (
      (webhook_amount_kobo IS NULL OR webhook_amount_kobo > 0) AND
      (verified_amount_kobo IS NULL OR verified_amount_kobo > 0) AND
      (fees_kobo IS NULL OR fees_kobo >= 0)
    ),
  CONSTRAINT paystack_webhook_events_credited_fields_check
    CHECK (
      outcome <> 'credited' OR
      (wallet_id IS NOT NULL AND ledger_entry_id IS NOT NULL AND verified_amount_kobo IS NOT NULL)
    )
);

CREATE INDEX paystack_webhook_events_outcome_received_idx
  ON paystack_webhook_events (outcome, received_at);

CREATE INDEX paystack_virtual_accounts_status_idx
  ON paystack_virtual_accounts (status);
)
  ,CONSTRAINT paystack_virtual_accounts_active_account_number_check
    CHECK (status <> 'active' OR account_number IS NOT NULL)
);

CREATE TABLE paystack_webhook_events (
  reference text PRIMARY KEY,
  event_type text NOT NULL,
  body_sha256 text NOT NULL,
  webhook_amount_kobo bigint,
  verified_amount_kobo bigint,
  fees_kobo bigint,
  currency text,
  virtual_account_id uuid REFERENCES paystack_virtual_accounts(id) ON DELETE RESTRICT,
  wallet_id uuid REFERENCES wallets(id) ON DELETE RESTRICT,
  ledger_entry_id uuid REFERENCES ledger_entries(id) ON DELETE RESTRICT,
  outcome text NOT NULL,
  review_reason text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT paystack_webhook_events_outcome_check
    CHECK (outcome IN ('credited', 'unmatched', 'rejected', 'needs_review')),
  CONSTRAINT paystack_webhook_events_body_sha256_check
    CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT paystack_webhook_events_amounts_check
    CHECK (
      (webhook_amount_kobo IS NULL OR webhook_amount_kobo > 0) AND
      (verified_amount_kobo IS NULL OR verified_amount_kobo > 0) AND
      (fees_kobo IS NULL OR fees_kobo >= 0)
    ),
  CONSTRAINT paystack_webhook_events_credited_fields_check
    CHECK (
      outcome <> 'credited' OR
      (wallet_id IS NOT NULL AND ledger_entry_id IS NOT NULL AND verified_amount_kobo IS NOT NULL)
    )
);

CREATE INDEX paystack_webhook_events_outcome_received_idx
  ON paystack_webhook_events (outcome, received_at);

CREATE INDEX paystack_virtual_accounts_status_idx
  ON paystack_virtual_accounts (status);
