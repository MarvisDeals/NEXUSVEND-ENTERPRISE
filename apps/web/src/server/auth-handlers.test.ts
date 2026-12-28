import {
  describe,
  expect,
  it,
  vi
} from "vitest";

import {
  createAuthHandlers
} from "./auth-handlers.js";

import type {
  createAuthService
} from "@nexusvend/services";

type AuthService = ReturnType<
  typeof createAuthService
>;

const AUTH_SECRET =
  "test-only-auth-secret-with-more-than-32-characters";

const OTP_CODE = "482916";

const SESSION_TOKEN =
  "test_session_token_abcdefghijklmnopqrstuvwxyz";

const USER = {
  id: "11111111-1111-4111-8111-111111111111",
  phone: "+2348012345678",
  createdAt: new Date("2026-01-01T10:00:00.000Z")
};

const SESSION = {
  id: "22222222-2222-4222-8222-222222222222",
  token: SESSION_TOKEN,
  expiresAt: new Date(
    Date.now() + 30 * 24 * 60 * 60 * 1000
  )
};

function createRequest(
  url: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    rawBody?: string;
  } = {}
): Request {
  const headers = new Headers(
    options.headers
  );

  let body: string | undefined;

  if (options.rawBody !== undefined) {
    body = options.rawBody;
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers.set(
      "Content-Type",
      "application/json"
    );
  }

  const requestInit: RequestInit = {
    method: options.method ?? "GET",
    headers
  };

  if (body !== undefined) {
    requestInit.body = body;
  }

  return new Request(url, requestInit);
}

function setup(
  appUrl = "http://localhost:3000"
) {
  const authService = {
    requestOtp: vi.fn().mockResolvedValue({
      ok: true
    }),

    verifyOtp: vi.fn().mockResolvedValue({
      ok: true,
      user: USER,
      session: SESSION
    }),

    authenticate: vi.fn().mockResolvedValue({
      userId: USER.id,
      sessionId: SESSION.id
    }),

    revokeSession: vi.fn().mockResolvedValue(
      undefined
    )
  } as unknown as AuthService;

  const lookupUser = vi.fn(
  async (): Promise<{
    id: string;
    phone: string;
    createdAt: Date;
  } | null> => USER
);

  const handlers = createAuthHandlers({
    authService,
    appUrl,
    lookupUser
  });

  return {
    handlers,
    authService,
    lookupUser
  };
}

function expectNoStore(
  response: Response
): void {
  expect(
    response.headers.get("cache-control")
  ).toBe("no-store");
}

describe("auth HTTP handlers", () => {
  describe("POST /api/auth/otp/request", () => {
    it("returns 202 without exposing the OTP", async () => {
      const {
        handlers,
        authService
      } = setup();

      const response = await handlers.requestOtp(
        createRequest(
          "http://localhost:3000/api/auth/otp/request",
          {
            method: "POST",
            body: {
              phone: "08012345678"
            },
            headers: {
              "x-vercel-forwarded-for": "203.0.113.10"
            }
          }
        )
      );

      expect(response.status).toBe(202);

      const responseText = await response.text();

    expect(JSON.parse(responseText)).toEqual({
    status: "sent"
    });

    expect(authService.requestOtp).toHaveBeenCalledWith(
    "+2348012345678",
    "203.0.113.10"
    );

expectNoStore(response);

      expect(responseText).not.toContain(OTP_CODE);
      expect(responseText).not.toContain(AUTH_SECRET);
    });

    it("does not trust x-forwarded-for", async () => {
      const {
        handlers,
        authService
      } = setup();

      const response = await handlers.requestOtp(
        createRequest(
          "http://localhost:3000/api/auth/otp/request",
          {
            method: "POST",
            body: {
              phone: "08012345678"
            },
            headers: {
              "x-forwarded-for": "203.0.113.10"
            }
          }
        )
      );

      expect(response.status).toBe(202);

      expect(authService.requestOtp).toHaveBeenCalledWith(
        "+2348012345678",
        null
      );
    });

    it("returns 400 for malformed JSON", async () => {
      const {
        handlers
      } = setup();

      const response = await handlers.requestOtp(
        createRequest(
          "http://localhost:3000/api/auth/otp/request",
          {
            method: "POST",
            rawBody: "{invalid"
          }
        )
      );

      expect(response.status).toBe(400);

      expect(await response.json()).toEqual({
        error: {
          code: "invalid_request",
          message: "A valid request body is required."
        }
      });

      expectNoStore(response);
    });

    it("returns 400 for an invalid request shape", async () => {
      const {
        handlers
      } = setup();

      const response = await handlers.requestOtp(
        createRequest(
          "http://localhost:3000/api/auth/otp/request",
          {
            method: "POST",
            body: {}
          }
        )
      );

      expect(response.status).toBe(400);

      expectNoStore(response);
    });

    it("returns 400 for an invalid Nigerian phone number", async () => {
      const {
        handlers,
        authService
      } = setup();

      const response = await handlers.requestOtp(
        createRequest(
          "http://localhost:3000/api/auth/otp/request",
          {
            method: "POST",
            body: {
              phone: "080123"
            }
          }
        )
      );

      expect(response.status).toBe(400);

      expect(await response.json()).toEqual({
        error: {
          code: "invalid_phone",
          message: "Enter a valid Nigerian phone number."
        }
      });

      expect(authService.requestOtp).not.toHaveBeenCalled();

      expectNoStore(response);
    });

    it("returns 429 with Retry-After for rate limits", async () => {
      const {
        handlers,
        authService
      } = setup();

      vi.mocked(
        authService.requestOtp
      ).mockResolvedValue({
        ok: false,
        reason: "rate_limited",
        limitReason: "cooldown",
        retryAfterSeconds: 42
      });

      const response = await handlers.requestOtp(
        createRequest(
          "http://localhost:3000/api/auth/otp/request",
          {
            method: "POST",
            body: {
              phone: "08012345678"
            }
          }
        )
      );

      expect(response.status).toBe(429);

      expect(
        response.headers.get("retry-after")
      ).toBe("42");

      expect(await response.json()).toEqual({
        error: {
          code: "rate_limited",
          message: "Please wait before requesting another code."
        }
      });

      expectNoStore(response);
    });

    it("returns 503 without exposing sender details", async () => {
      const {
        handlers,
        authService
      } = setup();

      vi.mocked(
        authService.requestOtp
      ).mockResolvedValue({
        ok: false,
        reason: "delivery_failed"
      });

      const response = await handlers.requestOtp(
        createRequest(
          "http://localhost:3000/api/auth/otp/request",
          {
            method: "POST",
            body: {
              phone: "08012345678"
            }
          }
        )
      );

      expect(response.status).toBe(503);

      const text = await response.text();

      expect(text).not.toContain(OTP_CODE);
      expect(text).not.toContain(AUTH_SECRET);

      expectNoStore(response);
    });

    it("rejects a mismatched Origin", async () => {
      const {
        handlers,
        authService
      } = setup();

      const response = await handlers.requestOtp(
        createRequest(
          "http://localhost:3000/api/auth/otp/request",
          {
            method: "POST",
            body: {
              phone: "08012345678"
            },
            headers: {
              origin: "https://attacker.example"
            }
          }
        )
      );

      expect(response.status).toBe(403);

      expect(authService.requestOtp).not.toHaveBeenCalled();

      expectNoStore(response);
    });
  });

  describe("POST /api/auth/otp/verify", () => {
    it("creates a web session cookie without returning the token", async () => {
      const {
        handlers
      } = setup();

      const response = await handlers.verifyOtp(
        createRequest(
          "http://localhost:3000/api/auth/otp/verify",
          {
            method: "POST",
            body: {
              phone: "08012345678",
              code: OTP_CODE,
              clientType: "web"
            }
          }
        )
      );

      expect(response.status).toBe(200);

      const responseText = await response.text();

    expect(JSON.parse(responseText)).toEqual({
    user: {
        id: USER.id,
        phone: USER.phone
    }
    });

      const cookie = response.headers.get(
        "set-cookie"
      );

      expect(cookie).toContain(
        "nexusvend_session="
      );

      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie).toContain("Path=/");
      expect(cookie).not.toContain("Secure");

      expect(responseText).not.toContain(SESSION_TOKEN);
      expect(responseText).not.toContain(OTP_CODE);
      expect(responseText).not.toContain(AUTH_SECRET);

      expectNoStore(response);
    });

    it("uses a Secure __Host- cookie for HTTPS", async () => {
      const {
        handlers
      } = setup("https://nexusvend.example");

      const response = await handlers.verifyOtp(
        createRequest(
          "https://nexusvend.example/api/auth/otp/verify",
          {
            method: "POST",
            body: {
              phone: "08012345678",
              code: OTP_CODE,
              clientType: "web"
            }
          }
        )
      );

      const cookie = response.headers.get(
        "set-cookie"
      );

      expect(cookie).toContain(
        "__Host-nexusvend_session="
      );

      expect(cookie).toContain("Secure");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie).toContain("Path=/");
      expect(cookie).not.toContain("Domain=");
    });

    it("returns the session token to mobile without setting a cookie", async () => {
      const {
        handlers
      } = setup();

      const response = await handlers.verifyOtp(
        createRequest(
          "http://localhost:3000/api/auth/otp/verify",
          {
            method: "POST",
            body: {
              phone: "08012345678",
              code: OTP_CODE,
              clientType: "mobile"
            }
          }
        )
      );

      expect(response.status).toBe(200);

      expect(await response.json()).toEqual({
        user: {
          id: USER.id,
          phone: USER.phone
        },
        token: SESSION_TOKEN,
        expiresAt: SESSION.expiresAt.toISOString()
      });

      expect(
        response.headers.get("set-cookie")
      ).toBeNull();

      expectNoStore(response);
    });

    it("returns 400 for a five-digit code", async () => {
      const {
        handlers,
        authService
      } = setup();

      const response = await handlers.verifyOtp(
        createRequest(
          "http://localhost:3000/api/auth/otp/verify",
          {
            method: "POST",
            body: {
              phone: "08012345678",
              code: "12345",
              clientType: "web"
            }
          }
        )
      );

      expect(response.status).toBe(400);

      expect(authService.verifyOtp).not.toHaveBeenCalled();

      expectNoStore(response);
    });

    it("returns 400 for an invalid phone number", async () => {
      const {
        handlers,
        authService
      } = setup();

      const response = await handlers.verifyOtp(
        createRequest(
          "http://localhost:3000/api/auth/otp/verify",
          {
            method: "POST",
            body: {
              phone: "123",
              code: OTP_CODE,
              clientType: "web"
            }
          }
        )
      );

      expect(response.status).toBe(400);

      expect(authService.verifyOtp).not.toHaveBeenCalled();

      expectNoStore(response);
    });

    it("returns the same generic 401 response for invalid codes", async () => {
      const {
        handlers,
        authService
      } = setup();

      vi.mocked(
        authService.verifyOtp
      ).mockResolvedValue({
        ok: false,
        reason: "invalid_or_expired_code"
      });

      const response = await handlers.verifyOtp(
        createRequest(
          "http://localhost:3000/api/auth/otp/verify",
          {
            method: "POST",
            body: {
              phone: "08012345678",
              code: "000000",
              clientType: "web"
            }
          }
        )
      );

      expect(response.status).toBe(401);

      expect(await response.json()).toEqual({
        error: {
          code: "invalid_or_expired_code",
          message: "The verification code is invalid or has expired."
        }
      });

      expect(
        response.headers.get("set-cookie")
      ).toBeNull();

      expectNoStore(response);
    });
  });

  describe("GET /api/auth/me", () => {
    it("authenticates with a Bearer token", async () => {
      const {
        handlers,
        authService,
        lookupUser
      } = setup();

      const response = await handlers.me(
        createRequest(
          "http://localhost:3000/api/auth/me",
          {
            headers: {
              authorization: `Bearer ${SESSION_TOKEN}`
            }
          }
        )
      );

      expect(response.status).toBe(200);

      expect(authService.authenticate).toHaveBeenCalledWith(
        SESSION_TOKEN
      );

      expect(lookupUser).toHaveBeenCalledWith(
        USER.id
      );

      expect(await response.json()).toEqual({
        user: {
          id: USER.id,
          phone: USER.phone,
          createdAt: USER.createdAt.toISOString()
        }
      });

      expectNoStore(response);
    });

    it("authenticates with the web session cookie", async () => {
      const {
        handlers,
        authService
      } = setup();

      const response = await handlers.me(
        createRequest(
          "http://localhost:3000/api/auth/me",
          {
            headers: {
              cookie: `nexusvend_session=${SESSION_TOKEN}`
            }
          }
        )
      );

      expect(response.status).toBe(200);

      expect(authService.authenticate).toHaveBeenCalledWith(
        SESSION_TOKEN
      );

      expectNoStore(response);
    });

    it("returns 401 when credentials are missing", async () => {
      const {
        handlers,
        authService
      } = setup();

      const response = await handlers.me(
        createRequest(
          "http://localhost:3000/api/auth/me"
        )
      );

      expect(response.status).toBe(401);

      expect(authService.authenticate).not.toHaveBeenCalled();

      expectNoStore(response);
    });

    it("does not fall back to a cookie when a Bearer header is supplied but invalid", async () => {
      const {
        handlers,
        authService
      } = setup();

      vi.mocked(
        authService.authenticate
      ).mockResolvedValue(null);

      const response = await handlers.me(
        createRequest(
          "http://localhost:3000/api/auth/me",
          {
            headers: {
              authorization: "Bearer invalid-token",
              cookie: `nexusvend_session=${SESSION_TOKEN}`
            }
          }
        )
      );

      expect(response.status).toBe(401);

      expect(authService.authenticate).toHaveBeenCalledWith(
        "invalid-token"
      );

      expectNoStore(response);
    });

    it("returns 401 if the authenticated user no longer exists", async () => {
      const {
        handlers,
        lookupUser
      } = setup();

      lookupUser.mockResolvedValue(null);

      const response = await handlers.me(
        createRequest(
          "http://localhost:3000/api/auth/me",
          {
            headers: {
              authorization: `Bearer ${SESSION_TOKEN}`
            }
          }
        )
      );

      expect(response.status).toBe(401);

      expectNoStore(response);
    });
  });

  describe("POST /api/auth/logout", () => {
    it("revokes a cookie session and clears the cookie", async () => {
      const {
        handlers,
        authService
      } = setup();

      const response = await handlers.logout(
        createRequest(
          "http://localhost:3000/api/auth/logout",
          {
            method: "POST",
            headers: {
              cookie: `nexusvend_session=${SESSION_TOKEN}`
            }
          }
        )
      );

      expect(response.status).toBe(200);

      expect(authService.revokeSession).toHaveBeenCalledWith(
        SESSION.id
      );

      expect(await response.json()).toEqual({
        status: "ok"
      });

      const cookie = response.headers.get(
        "set-cookie"
      );

      expect(cookie).toContain(
        "nexusvend_session="
      );

      expect(cookie).toContain("Max-Age=0");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Lax");

      expectNoStore(response);
    });

    it("revokes a mobile Bearer session without setting a cookie", async () => {
      const {
        handlers,
        authService
      } = setup();

      const response = await handlers.logout(
        createRequest(
          "http://localhost:3000/api/auth/logout",
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${SESSION_TOKEN}`
            }
          }
        )
      );

      expect(response.status).toBe(200);

      expect(authService.revokeSession).toHaveBeenCalledWith(
        SESSION.id
      );

      expect(
        response.headers.get("set-cookie")
      ).toBeNull();

      expectNoStore(response);
    });

    it("returns 401 when no session is supplied", async () => {
      const {
        handlers,
        authService
      } = setup();

      const response = await handlers.logout(
        createRequest(
          "http://localhost:3000/api/auth/logout",
          {
            method: "POST"
          }
        )
      );

      expect(response.status).toBe(401);

      expect(authService.revokeSession).not.toHaveBeenCalled();

      expectNoStore(response);
    });

    it("rejects a mismatched Origin", async () => {
      const {
        handlers,
        authService
      } = setup();

      const response = await handlers.logout(
        createRequest(
          "http://localhost:3000/api/auth/logout",
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${SESSION_TOKEN}`,
              origin: "https://attacker.example"
            }
          }
        )
      );

      expect(response.status).toBe(403);

      expect(authService.authenticate).not.toHaveBeenCalled();

      expect(authService.revokeSession).not.toHaveBeenCalled();

      expectNoStore(response);
    });
  });
});