
import {
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  bigint
} from "drizzle-orm/pg-core";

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
      .on(table.holdId)
  ]
);

export const databaseSchema = {
  users,
  wallets,
  walletHolds,
  ledgerEntries
};
