import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid
} from "drizzle-orm/pg-core";

import { sql } from "drizzle-orm";

export const users = pgTable(
  "users",
  {
    id: uuid("id")
      .primaryKey()
      .defaultRandom(),

    phone: text("phone")
      .notNull(),

    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "date"
    })
      .notNull()
      .defaultNow()
  },
  (table) => [
    unique("users_phone_key").on(table.phone)
  ]
);

export const wallets = pgTable(
  "wallets",
  {
    id: uuid("id")
      .primaryKey()
      .defaultRandom(),

    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, {
        onDelete: "restrict"
      }),

    currency: text("currency")
      .notNull()
      .default("NGN"),

    balanceKobo: bigint("balance_kobo", {
      mode: "number"
    })
      .notNull()
      .default(0),

    heldKobo: bigint("held_kobo", {
      mode: "number"
    })
      .notNull()
      .default(0),

    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "date"
    })
      .notNull()
      .defaultNow(),

    updatedAt: timestamp("updated_at", {
      withTimezone: true,
      mode: "date"
    })
      .notNull()
      .defaultNow()
  },
  (table) => [
    unique("wallets_user_id_key").on(table.userId)
  ]
);

export const walletHolds = pgTable(
  "wallet_holds",
  {
    id: uuid("id")
      .primaryKey()
      .defaultRandom(),

    walletId: uuid("wallet_id")
      .notNull()
      .references(() => wallets.id, {
        onDelete: "restrict"
      }),

    amountKobo: bigint("amount_kobo", {
      mode: "number"
    })
      .notNull(),

    status: text("status")
      .notNull()
      .default("active"),

    idempotencyKey: text("idempotency_key")
      .notNull(),

    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "date"
    })
      .notNull()
      .defaultNow(),

    resolvedAt: timestamp("resolved_at", {
      withTimezone: true,
      mode: "date"
    })
  },
  (table) => [
    unique("wallet_holds_idempotency_key_key")
      .on(table.idempotencyKey),

    index("wallet_holds_wallet_id_idx")
      .on(table.walletId)
  ]
);

export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: uuid("id")
      .primaryKey()
      .defaultRandom(),

    seq: bigint("seq", {
      mode: "number"
    })
      .generatedAlwaysAsIdentity(),

    walletId: uuid("wallet_id")
      .notNull()
      .references(() => wallets.id, {
        onDelete: "restrict"
      }),

    type: text("type")
      .notNull(),

    amountKobo: bigint("amount_kobo", {
      mode: "number"
    })
      .notNull(),

    balanceAfterKobo: bigint("balance_after_kobo", {
      mode: "number"
    })
      .notNull(),

    heldAfterKobo: bigint("held_after_kobo", {
      mode: "number"
    })
      .notNull(),

    holdId: uuid("hold_id")
      .references(() => walletHolds.id, {
        onDelete: "restrict"
      }),

    idempotencyKey: text("idempotency_key")
      .notNull(),

    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "date"
    })
      .notNull()
      .defaultNow()
  },
  (table) => [
    unique("ledger_entries_idempotency_key_key")
      .on(table.idempotencyKey),

    index("ledger_entries_wallet_created_at_idx")
      .on(table.walletId, table.createdAt),

    index("ledger_entries_hold_id_idx")
      .on(table.holdId),

    uniqueIndex("ledger_entries_wallet_seq_idx")
      .on(table.walletId, table.seq),

    uniqueIndex("ledger_entries_one_hold_per_hold_idx")
      .on(table.holdId)
      .where(sql`${table.type} = 'hold'`),

    uniqueIndex("ledger_entries_one_resolution_per_hold_idx")
      .on(table.holdId)
      .where(sql`${table.type} IN ('capture', 'release')`)
  ]
);

export const otpChallenges = pgTable(
  "otp_challenges",
  {
    id: uuid("id")
      .primaryKey()
      .defaultRandom(),

    phone: text("phone")
      .notNull(),

    codeHash: text("code_hash")
      .notNull(),

    ipHash: text("ip_hash"),

    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "date"
    })
      .notNull()
      .defaultNow(),

    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date"
    })
      .notNull(),

    attempts: integer("attempts")
      .notNull()
      .default(0),

    maxAttempts: integer("max_attempts")
      .notNull()
      .default(5),

    consumedAt: timestamp("consumed_at", {
      withTimezone: true,
      mode: "date"
    })
  },
  (table) => [
    index("otp_challenges_phone_created_at_idx")
      .on(table.phone, table.createdAt),

    index("otp_challenges_ip_hash_created_at_idx")
      .on(table.ipHash, table.createdAt)
      .where(sql`${table.ipHash} IS NOT NULL`),

    check(
      "otp_challenges_phone_e164_check",
      sql`${table.phone} ~ '^\\+[1-9][0-9]{7,14}$'`
    ),

    check(
      "otp_challenges_code_hash_check",
      sql`${table.codeHash} ~ '^[0-9a-f]{64}$'`
    ),

    check(
      "otp_challenges_ip_hash_check",
      sql`${table.ipHash} IS NULL OR ${table.ipHash} ~ '^[0-9a-f]{64}$'`
    ),

    check(
      "otp_challenges_expiry_check",
      sql`${table.expiresAt} > ${table.createdAt}`
    ),

    check(
      "otp_challenges_attempts_nonnegative_check",
      sql`${table.attempts} >= 0`
    ),

    check(
      "otp_challenges_max_attempts_positive_check",
      sql`${table.maxAttempts} > 0`
    ),

    check(
      "otp_challenges_attempts_limit_check",
      sql`${table.attempts} <= ${table.maxAttempts}`
    )
  ]
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id")
      .primaryKey()
      .defaultRandom(),

    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, {
        onDelete: "restrict"
      }),

    tokenHash: text("token_hash")
      .notNull(),

    clientType: text("client_type")
      .notNull(),

    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "date"
    })
      .notNull()
      .defaultNow(),

    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date"
    })
      .notNull(),

    revokedAt: timestamp("revoked_at", {
      withTimezone: true,
      mode: "date"
    })
  },
  (table) => [
    unique("sessions_token_hash_key")
      .on(table.tokenHash),

    index("sessions_user_id_idx")
      .on(table.userId),

    check(
      "sessions_token_hash_check",
      sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`
    ),

    check(
      "sessions_client_type_check",
      sql`${table.clientType} IN ('web', 'mobile')`
    ),

    check(
      "sessions_expiry_check",
      sql`${table.expiresAt} > ${table.createdAt}`
    )
  ]
);


export const paystackVirtualAccounts = pgTable(
  "paystack_virtual_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    customerCode: text("customer_code"),
    accountNumber: text("account_number"),
    currency: text("currency").notNull().default("NGN"),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow()
  },
  (table) => [
    unique("paystack_virtual_accounts_user_id_key").on(table.userId),
    unique("paystack_virtual_accounts_customer_code_key").on(table.customerCode),
    unique("paystack_virtual_accounts_account_number_key").on(table.accountNumber),
    check("paystack_virtual_accounts_currency_check", sql`${table.currency} = 'NGN'`),
    check("paystack_virtual_accounts_status_check", sql`${table.status} IN ('pending', 'active', 'failed', 'disabled')`),
    check("paystack_virtual_accounts_customer_code_nonempty_check", sql`${table.customerCode} IS NULL OR length(btrim(${table.customerCode})) > 0`),
    check("paystack_virtual_accounts_account_number_check", sql`${table.accountNumber} IS NULL OR ${table.accountNumber} ~ '^[0-9]{8,20}
  users,
  wallets,
  walletHolds,
  ledgerEntries,
  otpChallenges,
  sessions
};
`)
  ]
);

export const paystackWebhookEvents = pgTable(
  "paystack_webhook_events",
  {
    reference: text("reference").primaryKey(),
    eventType: text("event_type").notNull(),
    bodySha256: text("body_sha256").notNull(),
    webhookAmountKobo: bigint("webhook_amount_kobo", { mode: "number" }),
    verifiedAmountKobo: bigint("verified_amount_kobo", { mode: "number" }),
    feesKobo: bigint("fees_kobo", { mode: "number" }),
    currency: text("currency"),
    virtualAccountId: uuid("virtual_account_id").references(() => paystackVirtualAccounts.id, { onDelete: "restrict" }),
    walletId: uuid("wallet_id").references(() => wallets.id, { onDelete: "restrict" }),
    ledgerEntryId: uuid("ledger_entry_id").references(() => ledgerEntries.id, { onDelete: "restrict" }),
    outcome: text("outcome").notNull(),
    reviewReason: text("review_reason"),
    receivedAt: timestamp("received_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true, mode: "date" }).notNull().defaultNow()
  },
  (table) => [
    index("paystack_webhook_events_outcome_received_idx").on(table.outcome, table.receivedAt),
    check("paystack_webhook_events_outcome_check", sql`${table.outcome} IN ('credited', 'unmatched', 'rejected', 'needs_review')`),
    check("paystack_webhook_events_body_sha256_check", sql`${table.bodySha256} ~ '^[0-9a-f]{64}
  users,
  wallets,
  walletHolds,
  ledgerEntries,
  otpChallenges,
  sessions
};
`),
    check("paystack_webhook_events_amounts_check", sql`(${table.webhookAmountKobo} IS NULL OR ${table.webhookAmountKobo} > 0) AND (${table.verifiedAmountKobo} IS NULL OR ${table.verifiedAmountKobo} > 0) AND (${table.feesKobo} IS NULL OR ${table.feesKobo} >= 0)`),
    check("paystack_webhook_events_credited_fields_check", sql`${table.outcome} <> 'credited' OR (${table.walletId} IS NOT NULL AND ${table.ledgerEntryId} IS NOT NULL AND ${table.verifiedAmountKobo} IS NOT NULL)`)
  ]
);
\nexport const databaseSchema = {
  users,
  wallets,
  walletHolds,
  ledgerEntries,
  otpChallenges,
  sessions
};
