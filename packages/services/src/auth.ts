
import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual
} from "node:crypto";

import {
  sql
} from "drizzle-orm";

import type {
  NodePgDatabase
} from "drizzle-orm/node-postgres";

import {
  OTP_LENGTH,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_SECONDS,
  SESSION_TTL_SECONDS,
  decideOtpRequest
} from "@nexusvend/core/auth-policy";

import type {
  databaseSchema
} from "@nexusvend/db/schema";

import type {
  OtpSender
} from "./otp-sender.js";

type AuthDatabase = NodePgDatabase<
  typeof databaseSchema
>;

type AuthTransaction = Parameters<
  Parameters<AuthDatabase["transaction"]>[0]
>[0];

export type AuthClock = () => number;

export interface CreateAuthServiceOptions {
  db: AuthDatabase;
  otpSender: OtpSender;
  authSecret: string;
  clock?: AuthClock;
}

export type OtpRateLimitReason =
  | "cooldown"
  | "phone_hourly_limit"
  | "ip_hourly_limit";

export type RequestOtpResult =
  | {
      ok: true;
    }
  | {
      ok: false;
      reason: "rate_limited";
      limitReason: OtpRateLimitReason;
      retryAfterSeconds: number;
    }
  | {
      ok: false;
      reason: "delivery_failed";
    };

export interface VerifyOtpInput {
  phone: string;
  code: string;
  clientType: "web" | "mobile";
}

export type VerifyOtpResult =
  | {
      ok: true;
      user: {
        id: string;
        phone: string;
        createdAt: Date;
      };
      session: {
        id: string;
        token: string;
        expiresAt: Date;
      };
    }
  | {
      ok: false;
      reason: "invalid_or_expired_code";
    };

export interface AuthenticatedSession {
  userId: string;
  sessionId: string;
}

interface OtpChallengeRow {
  id: string;
  code_hash: string;
  attempts: number;
  max_attempts: number;
}

interface UserRow {
  id: string;
  phone: string;
  created_at: Date | string;
}

interface SessionRow {
  id: string;
  user_id: string;
}

const HOUR_MS = 60 * 60 * 1000;

const INVALID_CODE_RESULT: VerifyOtpResult = {
  ok: false,
  reason: "invalid_or_expired_code"
};

function toDate(value: Date | string): Date {
  return value instanceof Date
    ? value
    : new Date(value);
}

function rows<T>(
  result: {
    rows: T[];
  }
): T[] {
  return result.rows;
}

function createOtpCode(): string {
  return String(
    randomInt(0, 10 ** OTP_LENGTH)
  ).padStart(OTP_LENGTH, "0");
}

function createOtpHash(
  authSecret: string,
  challengeId: string,
  phone: string,
  code: string
): string {
  return createHmac("sha256", authSecret)
    .update(`${challengeId}:${phone}:${code}`)
    .digest("hex");
}

function createIpHash(
  authSecret: string,
  ipAddress: string
): string {
  return createHmac("sha256", authSecret)
    .update(ipAddress)
    .digest("hex");
}

function createSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

function hashSessionToken(token: string): string {
  return createHash("sha256")
    .update(token)
    .digest("hex");
}

function safeHashEqual(
  expectedHex: string,
  actualHex: string
): boolean {
  if (
    !/^[a-f0-9]{64}$/.test(expectedHex) ||
    !/^[a-f0-9]{64}$/.test(actualHex)
  ) {
    return false;
  }

  const expected = Buffer.from(
    expectedHex,
    "hex"
  );

  const actual = Buffer.from(
    actualHex,
    "hex"
  );

  if (expected.length !== actual.length) {
    return false;
  }

  return timingSafeEqual(
    expected,
    actual
  );
}

/**
 * Produces a stable signed 64-bit advisory-lock key.
 *
 * Raw phone numbers and IP addresses are never passed
 * directly to PostgreSQL as advisory-lock keys.
 *
 * The namespace keeps phone and IP lock spaces separate.
 */
function createAdvisoryLockKey(
  namespace: "phone" | "ip",
  value: string
): string {
  const digest = createHash("sha256")
    .update(`${namespace}:${value}`)
    .digest();

  return digest.readBigInt64BE(0).toString();
}

function isValidE164Phone(phone: string): boolean {
  return /^\+[1-9][0-9]{7,14}$/.test(phone);
}

export function createAuthService(
  options: CreateAuthServiceOptions
) {
  const {
    db,
    otpSender,
    authSecret
  } = options;

  const clock = options.clock ?? Date.now;

  if (authSecret.length < 32) {
    throw new Error(
      "AUTH_SECRET must contain at least 32 characters."
    );
  }

  async function acquirePhoneLock(
    transaction: AuthTransaction,
    phone: string
  ): Promise<void> {
    const lockKey = createAdvisoryLockKey(
      "phone",
      phone
    );

    await transaction.execute(
      sql`
        SELECT pg_advisory_xact_lock(
          ${lockKey}::bigint
        )
      `
    );
  }

  async function acquireIpLock(
    transaction: AuthTransaction,
    ipHash: string
  ): Promise<void> {
    const lockKey = createAdvisoryLockKey(
      "ip",
      ipHash
    );

    await transaction.execute(
      sql`
        SELECT pg_advisory_xact_lock(
          ${lockKey}::bigint
        )
      `
    );
  }

  async function requestOtp(
    phone: string,
    ipAddress: string | null
  ): Promise<RequestOtpResult> {
    if (!isValidE164Phone(phone)) {
      throw new Error(
        "requestOtp requires a normalized E.164 phone number."
      );
    }

    const now = clock();
    const code = createOtpCode();

    const ipHash = ipAddress
      ? createIpHash(authSecret, ipAddress)
      : null;

    const challengeId = randomUUID();

    const codeHash = createOtpHash(
      authSecret,
      challengeId,
      phone,
      code
    );

    const transactionResult = await db.transaction(
      async (transaction) => {
        // The lock order is always phone first, then IP.
        await acquirePhoneLock(
          transaction,
          phone
        );

        if (ipHash !== null) {
          await acquireIpLock(
            transaction,
            ipHash
          );
        }

        const phoneHistory = rows(
          await transaction.execute(
            sql`
              SELECT created_at
              FROM otp_challenges
              WHERE
                phone = ${phone}
                AND created_at >= ${
                  new Date(now - HOUR_MS)
                }
              ORDER BY created_at DESC
            `
          )
        ) as Array<{
          created_at: Date | string;
        }>;

        let ipHistory: Array<{
          created_at: Date | string;
        }> = [];

        if (ipHash !== null) {
          ipHistory = rows(
            await transaction.execute(
              sql`
                SELECT created_at
                FROM otp_challenges
                WHERE
                  ip_hash = ${ipHash}
                  AND created_at >= ${
                    new Date(now - HOUR_MS)
                  }
                ORDER BY created_at DESC
              `
            )
          ) as Array<{
            created_at: Date | string;
          }>;
        }

        const decision = decideOtpRequest({
          now,
          phoneSendTimes: phoneHistory.map(
            (entry) => toDate(
              entry.created_at
            ).getTime()
          ),
          ipSendTimes: ipHash === null
            ? null
            : ipHistory.map(
                (entry) => toDate(
                  entry.created_at
                ).getTime()
              )
        });

        if (!decision.allowed) {
          return {
            allowed: false as const,
            reason: decision.reason,
            retryAfterSeconds:
              decision.retryAfterSeconds
          };
        }

        await transaction.execute(
          sql`
            INSERT INTO otp_challenges (
              id,
              phone,
              code_hash,
              ip_hash,
              created_at,
              expires_at,
              attempts,
              max_attempts
            )
            VALUES (
              ${challengeId},
              ${phone},
              ${codeHash},
              ${ipHash},
              ${new Date(now)},
              ${
                new Date(
                  now + OTP_TTL_SECONDS * 1000
                )
              },
              0,
              ${OTP_MAX_ATTEMPTS}
            )
          `
        );

        return {
          allowed: true as const,
          challengeId
        };
      }
    );

    if (!transactionResult.allowed) {
      return {
        ok: false,
        reason: "rate_limited",
        limitReason: transactionResult.reason,
        retryAfterSeconds: Math.max(
          1,
          Math.floor(
            transactionResult.retryAfterSeconds
          )
        )
      };
    }

    // Delivery occurs only after the challenge transaction commits.
    try {
      await otpSender.send(
        phone,
        code
      );
    } catch {
      // Do not expose sender errors or their contents.
      await db.execute(
        sql`
          UPDATE otp_challenges
          SET consumed_at = COALESCE(
            consumed_at,
            ${new Date(clock())}
          )
          WHERE id = ${transactionResult.challengeId}
        `
      );

      return {
        ok: false,
        reason: "delivery_failed"
      };
    }

    return {
      ok: true
    };
  }

  async function verifyOtp(
    input: VerifyOtpInput
  ): Promise<VerifyOtpResult> {
    const {
      phone,
      code,
      clientType
    } = input;

    if (
      !isValidE164Phone(phone) ||
      !/^\d{6}$/.test(code) ||
      (clientType !== "web" &&
        clientType !== "mobile")
    ) {
      return INVALID_CODE_RESULT;
    }

    const now = clock();

    const sessionToken = createSessionToken();

    const sessionTokenHash =
      hashSessionToken(sessionToken);

    const sessionExpiresAt = new Date(
      now + SESSION_TTL_SECONDS * 1000
    );

    return db.transaction(
      async (transaction) => {
        // Verification and requests share the same phone lock.
        await acquirePhoneLock(
          transaction,
          phone
        );

        const latestRows = rows(
          await transaction.execute(
            sql`
              SELECT
                id,
                code_hash,
                attempts,
                max_attempts
              FROM otp_challenges
              WHERE phone = ${phone}
              ORDER BY created_at DESC, id DESC
              LIMIT 1
            `
          )
        ) as unknown as OtpChallengeRow[];
        const latest = latestRows[0];

        if (!latest) {
          return INVALID_CODE_RESULT;
        }

        // Increment one attempt atomically, only while eligible.
        const attemptRows = rows(
          await transaction.execute(
            sql`
              UPDATE otp_challenges
              SET attempts = attempts + 1
              WHERE
                id = ${latest.id}
                AND consumed_at IS NULL
                AND expires_at > ${new Date(now)}
                AND attempts < max_attempts
              RETURNING
                id,
                code_hash,
                attempts,
                max_attempts
            `
          )
        ) as unknown as OtpChallengeRow[];

        const challenge = attemptRows[0];

        if (!challenge) {
          return INVALID_CODE_RESULT;
        }

        const suppliedHash = createOtpHash(
          authSecret,
          challenge.id,
          phone,
          code
        );

        if (
          !safeHashEqual(
            challenge.code_hash,
            suppliedHash
          )
        ) {
          // Return normally so the failed attempt is committed.
          return INVALID_CODE_RESULT;
        }

        const consumedRows = rows(
          await transaction.execute(
            sql`
              UPDATE otp_challenges
              SET consumed_at = ${new Date(now)}
              WHERE
                id = ${challenge.id}
                AND consumed_at IS NULL
              RETURNING id
            `
          )
        );

        if (consumedRows.length !== 1) {
          return INVALID_CODE_RESULT;
        }

        // Create the user only if the phone is not registered.
        await transaction.execute(
          sql`
            INSERT INTO users (phone)
            VALUES (${phone})
            ON CONFLICT (phone) DO NOTHING
          `
        );

        const userRows = rows(
          await transaction.execute(
            sql`
              SELECT id, phone, created_at
              FROM users
              WHERE phone = ${phone}
              LIMIT 1
            `
          )
        ) as unknown as UserRow[];

        const user = userRows[0];

        if (!user) {
          throw new Error(
            "User lookup failed after OTP verification."
          );
        }

        // Ensure exactly one wallet exists for this user.
        await transaction.execute(
          sql`
            INSERT INTO wallets (user_id)
            VALUES (${user.id})
            ON CONFLICT (user_id) DO NOTHING
          `
        );

        const sessionRows = rows(
          await transaction.execute(
            sql`
              INSERT INTO sessions (
                user_id,
                token_hash,
                client_type,
                created_at,
                expires_at
              )
              VALUES (
                ${user.id},
                ${sessionTokenHash},
                ${clientType},
                ${new Date(now)},
                ${sessionExpiresAt}
              )
              RETURNING id, user_id
            `
          )
        ) as unknown as SessionRow[];
        const session = sessionRows[0];

        if (!session) {
          throw new Error(
            "Session creation failed."
          );
        }

        return {
          ok: true,
          user: {
            id: user.id,
            phone: user.phone,
            createdAt: toDate(user.created_at)
          },
          session: {
            id: session.id,
            token: sessionToken,
            expiresAt: sessionExpiresAt
          }
        };
      }
    );
  }

  async function authenticate(
    sessionToken: string
  ): Promise<AuthenticatedSession | null> {
    if (
      typeof sessionToken !== "string" ||
      sessionToken.length < 20 ||
      sessionToken.length > 200
    ) {
      return null;
    }

    const tokenHash = hashSessionToken(
      sessionToken
    );

    const sessionRows = rows(
      await db.execute(
        sql`
          SELECT
            id,
            user_id
          FROM sessions
          WHERE
            token_hash = ${tokenHash}
            AND revoked_at IS NULL
            AND expires_at > ${new Date(clock())}
          LIMIT 1
        `
      )
    ) as unknown as SessionRow[];

    const session = sessionRows[0];

    if (!session) {
      return null;
    }

    return {
      userId: session.user_id,
      sessionId: session.id
    };
  }

  async function revokeSession(
    sessionId: string
  ): Promise<void> {
    if (
      typeof sessionId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        sessionId
      )
    ) {
      return;
    }

    await db.execute(
      sql`
        UPDATE sessions
        SET revoked_at = COALESCE(
          revoked_at,
          ${new Date(clock())}
        )
        WHERE id = ${sessionId}
      `
    );
  }

  return {
    requestOtp,
    verifyOtp,
    authenticate,
    revokeSession
  };
}
