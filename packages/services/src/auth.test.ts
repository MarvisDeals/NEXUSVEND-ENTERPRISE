
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it
} from "vitest";

import {
  Pool
} from "pg";

import {
  createDb
} from "@nexusvend/db";

import {
  createAuthService
} from "./auth.js";

import {
  FakeOtpSender
} from "./testing/fake-otp-sender.js";

const testDatabaseUrl =
  process.env["TEST_DATABASE_URL"];

if (!testDatabaseUrl) {
  throw new Error(
    "TEST_DATABASE_URL is required for authentication tests."
  );
}

const cleanupPool = new Pool({
  connectionString: testDatabaseUrl,
  max: 3,
  connectionTimeoutMillis: 10_000
});

const database = createDb(testDatabaseUrl);

const db = database.db;

const AUTH_SECRET =
  "test-auth-secret-that-is-at-least-32-characters-long";

let sender: FakeOtpSender;
let auth: ReturnType<typeof createAuthService>;

let now: number;
let phoneCounter = 1;

const phonesUsed: Set<string> = new Set();

function nextPhone(): string {
  const suffix = String(phoneCounter++)
    .padStart(9, "0");

  const phone = `+2348${suffix}`;

  phonesUsed.add(phone);

  return phone;
}

function createService(): void {
  sender = new FakeOtpSender();

  auth = createAuthService({
    db,
    otpSender: sender,
    authSecret: AUTH_SECRET,
    clock: () => now
  });
}

function latestSentCode(): string {
  const sent = sender.sent.at(-1);

  if (!sent) {
    throw new Error(
      "Expected an OTP to have been sent."
    );
  }

  return sent.code;
}

async function requestCode(
  phone: string,
  ip: string | null = "203.0.113.10"
): Promise<string> {
  const result = await auth.requestOtp(
    phone,
    ip
  );

  expect(result).toEqual({
    ok: true
  });

  return latestSentCode();
}

async function readChallenge(
  phone: string
): Promise<{
  id: string;
  code_hash: string;
  ip_hash: string | null;
  attempts: number;
  max_attempts: number;
  consumed_at: Date | null;
  expires_at: Date;
} | null> {
  const result = await cleanupPool.query(
    `
      SELECT
        id,
        code_hash,
        ip_hash,
        attempts,
        max_attempts,
        consumed_at,
        expires_at
      FROM otp_challenges
      WHERE phone = $1
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `,
    [phone]
  );

  return result.rows[0] ?? null;
}

async function cleanupPhone(
  phone: string
): Promise<void> {
  await cleanupPool.query(
    `
      DELETE FROM otp_challenges
      WHERE phone = $1
    `,
    [phone]
  );

  await cleanupPool.query(
    `
      DELETE FROM sessions
      WHERE user_id IN (
        SELECT id
        FROM users
        WHERE phone = $1
      )
    `,
    [phone]
  );

  await cleanupPool.query(
    `
      DELETE FROM wallets
      WHERE user_id IN (
        SELECT id
        FROM users
        WHERE phone = $1
      )
    `,
    [phone]
  );

  await cleanupPool.query(
    `
      DELETE FROM users
      WHERE phone = $1
    `,
    [phone]
  );
}

beforeAll(async () => {
  now = Date.UTC(2026, 0, 1, 12, 0, 0);
});

beforeEach(() => {
  now = Date.UTC(2026, 0, 1, 12, 0, 0);

  createService();
});

afterEach(async () => {
  for (const phone of phonesUsed) {
    await cleanupPhone(phone);
  }

  phonesUsed.clear();
});

afterAll(async () => {
  await database.close();
  await cleanupPool.end();
});

describe("OTP request", () => {
  it("creates a challenge and sends one six-digit OTP", async () => {
    const phone = nextPhone();

    const result = await auth.requestOtp(
      phone,
      "203.0.113.10"
    );

    expect(result).toEqual({
      ok: true
    });

    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]?.phone).toBe(phone);
    expect(sender.sent[0]?.code).toMatch(/^\d{6}$/);
  });

  it("stores only a 64-character hash, not the raw OTP", async () => {
    const phone = nextPhone();

    await requestCode(phone);

    const code = latestSentCode();
    const challenge = await readChallenge(phone);

    expect(challenge).not.toBeNull();
    expect(challenge?.code_hash).toMatch(
      /^[a-f0-9]{64}$/
    );
    expect(challenge?.code_hash).not.toBe(code);
  });

  it("stores an HMAC hash of the IP, never the raw IP", async () => {
    const phone = nextPhone();
    const ip = "203.0.113.15";

    await requestCode(phone, ip);

    const challenge = await readChallenge(phone);

    expect(challenge?.ip_hash).toMatch(
      /^[a-f0-9]{64}$/
    );
    expect(challenge?.ip_hash).not.toBe(ip);
  });

  it("does not expose the OTP in the service result", async () => {
    const phone = nextPhone();

    const result = await auth.requestOtp(
      phone,
      null
    );

    expect(JSON.stringify(result)).not.toMatch(
      /\d{6}/
    );
  });

  it("enforces the resend cooldown", async () => {
    const phone = nextPhone();

    await requestCode(phone);

    const result = await auth.requestOtp(
      phone,
      "203.0.113.10"
    );

    expect(result).toMatchObject({
      ok: false,
      reason: "rate_limited",
      limitReason: "cooldown"
    });

    if (
      result.ok === false &&
      result.reason === "rate_limited"
    ) {
      expect(result.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    }

    expect(sender.sent).toHaveLength(1);
  });

  it("allows another request after the 60-second cooldown", async () => {
    const phone = nextPhone();

    await requestCode(phone);

    now += 60_000;

    const result = await auth.requestOtp(
      phone,
      "203.0.113.10"
    );

    expect(result).toEqual({
      ok: true
    });

    expect(sender.sent).toHaveLength(2);
  });

  it("enforces the five-send phone hourly limit", async () => {
    const phone = nextPhone();

    for (let index = 0; index < 5; index += 1) {
      const result = await auth.requestOtp(
        phone,
        "203.0.113.10"
      );

      expect(result).toEqual({
        ok: true
      });

      if (index < 4) {
        now += 60_000;
      }
    }

    now += 60_000;

    const blocked = await auth.requestOtp(
      phone,
      "203.0.113.10"
    );

    expect(blocked).toMatchObject({
      ok: false,
      reason: "rate_limited",
      limitReason: "phone_hourly_limit"
    });

    expect(sender.sent).toHaveLength(5);
  });

  it("enforces the twenty-send IP hourly limit", async () => {
    const ip = "203.0.113.25";

    for (let index = 0; index < 20; index += 1) {
      const phone = nextPhone();

      const result = await auth.requestOtp(
        phone,
        ip
      );

      expect(result).toEqual({
        ok: true
      });

      now += 60_000;
    }

    const blocked = await auth.requestOtp(
      nextPhone(),
      ip
    );

    expect(blocked).toMatchObject({
      ok: false,
      reason: "rate_limited",
      limitReason: "ip_hourly_limit"
    });

    expect(sender.sent).toHaveLength(20);
  });

  it("skips only IP rate limiting when the IP is unknown", async () => {
    for (let index = 0; index < 21; index += 1) {
      const result = await auth.requestOtp(
        nextPhone(),
        null
      );

      expect(result).toEqual({
        ok: true
      });
    }

    expect(sender.sent).toHaveLength(21);
  });

  it("consumes the challenge when delivery fails", async () => {
    const phone = nextPhone();

    sender.shouldFail = true;

    const result = await auth.requestOtp(
      phone,
      "203.0.113.10"
    );

    expect(result).toEqual({
      ok: false,
      reason: "delivery_failed"
    });

    const challenge = await readChallenge(phone);

    expect(challenge?.consumed_at).not.toBeNull();
    expect(sender.sent).toHaveLength(0);
  });

  it("does not return provider error details on delivery failure", async () => {
    const phone = nextPhone();

    sender.shouldFail = true;

    const result = await auth.requestOtp(
      phone,
      null
    );

    expect(JSON.stringify(result)).not.toContain(
      "OTP delivery failed"
    );
  });

  it("rejects non-E.164 phone input", async () => {
    await expect(
      auth.requestOtp(
        "08012345678",
        null
      )
    ).rejects.toThrow(
      "requestOtp requires a normalized E.164 phone number."
    );

    expect(sender.sent).toHaveLength(0);
  });
});

describe("OTP verification", () => {
  it("creates a user, zero-balance wallet and session for a valid code", async () => {
    const phone = nextPhone();

    const code = await requestCode(phone);

    const result = await auth.verifyOtp({
      phone,
      code,
      clientType: "web"
    });

    expect(result.ok).toBe(true);

    if (!result.ok) {
      throw new Error("Expected OTP verification to succeed.");
    }

    expect(result.user.phone).toBe(phone);
    expect(result.user.id).toMatch(
      /^[0-9a-f-]{36}$/i
    );

    expect(result.session.token.length).toBeGreaterThan(20);
    expect(result.session.expiresAt.getTime()).toBe(
      now + 30 * 24 * 60 * 60 * 1000
    );

    const walletResult = await cleanupPool.query(
      `
        SELECT balance_kobo, held_kobo
        FROM wallets
        WHERE user_id = $1
      `,
      [result.user.id]
    );

    expect(walletResult.rows).toHaveLength(1);
    expect(walletResult.rows[0]).toEqual({
      balance_kobo: "0",
      held_kobo: "0"
    });
  });

  it("stores only a hash of the session token", async () => {
    const phone = nextPhone();
    const code = await requestCode(phone);

    const result = await auth.verifyOtp({
      phone,
      code,
      clientType: "mobile"
    });

    expect(result.ok).toBe(true);

    if (!result.ok) {
      throw new Error("Expected OTP verification to succeed.");
    }

    const stored = await cleanupPool.query(
      `
        SELECT token_hash
        FROM sessions
        WHERE id = $1
      `,
      [result.session.id]
    );

    const tokenHash = stored.rows[0]?.token_hash;

    expect(tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(tokenHash).not.toBe(result.session.token);
  });

  it("increments attempts for a wrong code", async () => {
  const phone = nextPhone();

  // First request an OTP.
  await requestCode(phone);

  // Retrieve the OTP after it has been sent.
  const correctCode = latestSentCode();

  // Guarantee that the submitted code is incorrect.
  const wrongCode =
    correctCode === "000000"
      ? "000001"
      : "000000";

  const result = await auth.verifyOtp({
    phone,
    code: wrongCode,
    clientType: "web"
  });

  expect(result).toEqual({
    ok: false,
    reason: "invalid_or_expired_code"
  });

  const challenge = await readChallenge(phone);

  expect(challenge?.attempts).toBe(1);
});

  it("blocks the correct code after five wrong attempts", async () => {
    const phone = nextPhone();
    const correctCode = await requestCode(phone);

    for (let index = 0; index < 5; index += 1) {

    const correctCode = latestSentCode();
    const wrongCode = correctCode === "000000" ? "000001" : "000000";
      const result = await auth.verifyOtp({
        phone,
        code: wrongCode,
        clientType: "web"
      });

      expect(result).toEqual({
        ok: false,
        reason: "invalid_or_expired_code"
      });
    }

    const correctAttempt = await auth.verifyOtp({
      phone,
      code: correctCode,
      clientType: "web"
    });

    expect(correctAttempt).toEqual({
      ok: false,
      reason: "invalid_or_expired_code"
    });

    const challenge = await readChallenge(phone);

    expect(challenge?.attempts).toBe(5);
  });

  it("rejects an expired code", async () => {
    const phone = nextPhone();
    const code = await requestCode(phone);

    now += 5 * 60 * 1000 + 1;

    const result = await auth.verifyOtp({
      phone,
      code,
      clientType: "web"
    });

    expect(result).toEqual({
      ok: false,
      reason: "invalid_or_expired_code"
    });
  });

  it("does not allow a code to be reused", async () => {
    const phone = nextPhone();
    const code = await requestCode(phone);

    const first = await auth.verifyOtp({
      phone,
      code,
      clientType: "web"
    });

    expect(first.ok).toBe(true);

    const second = await auth.verifyOtp({
      phone,
      code,
      clientType: "web"
    });

    expect(second).toEqual({
      ok: false,
      reason: "invalid_or_expired_code"
    });
  });

  it("invalidates the older code after a newer challenge is requested", async () => {
    const phone = nextPhone();

    const olderCode = await requestCode(phone);

    now += 60_000;

    const newerCode = await requestCode(phone);

    expect(newerCode).not.toBe(olderCode);

    const olderResult = await auth.verifyOtp({
      phone,
      code: olderCode,
      clientType: "web"
    });

    expect(olderResult).toEqual({
      ok: false,
      reason: "invalid_or_expired_code"
    });

    const newerResult = await auth.verifyOtp({
      phone,
      code: newerCode,
      clientType: "web"
    });

    expect(newerResult.ok).toBe(true);
  });

  it("reuses the existing user and wallet for the same phone", async () => {
    const phone = nextPhone();

    const firstCode = await requestCode(phone);

    const first = await auth.verifyOtp({
      phone,
      code: firstCode,
      clientType: "web"
    });

    expect(first.ok).toBe(true);

    if (!first.ok) {
      throw new Error("First verification failed.");
    }

    now += 60_000;

    const secondCode = await requestCode(phone);

    const second = await auth.verifyOtp({
      phone,
      code: secondCode,
      clientType: "mobile"
    });

    expect(second.ok).toBe(true);

    if (!second.ok) {
      throw new Error("Second verification failed.");
    }

    expect(second.user.id).toBe(first.user.id);

    const walletCount = await cleanupPool.query(
      `
        SELECT COUNT(*)::integer AS count
        FROM wallets
        WHERE user_id = $1
      `,
      [first.user.id]
    );

    expect(walletCount.rows[0]?.count).toBe(1);
  });

  it("returns the same failure shape for malformed and unknown codes", async () => {
    const phone = nextPhone();

    const malformed = await auth.verifyOtp({
      phone,
      code: "123",
      clientType: "web"
    });

    const unknown = await auth.verifyOtp({
      phone,
      code: "123456",
      clientType: "web"
    });

    expect(malformed).toEqual({
      ok: false,
      reason: "invalid_or_expired_code"
    });

    expect(unknown).toEqual(malformed);
  });

  it("allows exactly one success for concurrent correct submissions", async () => {
    const phone = nextPhone();
    const code = await requestCode(phone);

    const results = await Promise.all([
      auth.verifyOtp({
        phone,
        code,
        clientType: "web"
      }),
      auth.verifyOtp({
        phone,
        code,
        clientType: "web"
      })
    ]);

    expect(
      results.filter((result) => result.ok)
    ).toHaveLength(1);

    expect(
      results.filter((result) => !result.ok)
    ).toHaveLength(1);

    const userCount = await cleanupPool.query(
      `
        SELECT COUNT(*)::integer AS count
        FROM users
        WHERE phone = $1
      `,
      [phone]
    );

    expect(userCount.rows[0]?.count).toBe(1);

    const sessionCount = await cleanupPool.query(
      `
        SELECT COUNT(*)::integer AS count
        FROM sessions
        WHERE user_id = (
          SELECT id
          FROM users
          WHERE phone = $1
        )
      `,
      [phone]
    );

    expect(sessionCount.rows[0]?.count).toBe(1);
  });
});

describe("session authentication", () => {
  async function createSessionForPhone(
    phone: string
  ): Promise<{
    token: string;
    id: string;
    userId: string;
  }> {
    const code = await requestCode(phone);

    const result = await auth.verifyOtp({
      phone,
      code,
      clientType: "web"
    });

    if (!result.ok) {
      throw new Error("Session setup failed.");
    }

    return {
      token: result.session.token,
      id: result.session.id,
      userId: result.user.id
    };
  }

  it("authenticates a valid session token", async () => {
    const phone = nextPhone();
    const session = await createSessionForPhone(phone);

    const result = await auth.authenticate(
      session.token
    );

    expect(result).toEqual({
      userId: session.userId,
      sessionId: session.id
    });
  });

  it("returns null for an empty, malformed or unknown token", async () => {
    expect(
      await auth.authenticate("")
    ).toBeNull();

    expect(
      await auth.authenticate("garbage")
    ).toBeNull();

    expect(
      await auth.authenticate(
        "a".repeat(64)
      )
    ).toBeNull();
  });

  it("revokes a session", async () => {
    const phone = nextPhone();
    const session = await createSessionForPhone(phone);

    await auth.revokeSession(session.id);

    expect(
      await auth.authenticate(session.token)
    ).toBeNull();
  });

  it("allows session revocation to be repeated", async () => {
    const phone = nextPhone();
    const session = await createSessionForPhone(phone);

    await auth.revokeSession(session.id);
    await auth.revokeSession(session.id);

    expect(
      await auth.authenticate(session.token)
    ).toBeNull();
  });

  it("rejects a session after its absolute expiry", async () => {
    const phone = nextPhone();
    const session = await createSessionForPhone(phone);

    now += 30 * 24 * 60 * 60 * 1000 + 1;

    expect(
      await auth.authenticate(session.token)
    ).toBeNull();
  });
});
