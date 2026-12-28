import {
  isIP
} from "node:net";

import type {
  createAuthService
} from "@nexusvend/services";

type AuthService = ReturnType<
  typeof createAuthService
>;

interface AuthUser {
  id: string;
  phone: string;
  createdAt: Date;
}

export interface AuthHandlerDependencies {
  authService: AuthService;

  appUrl: string;

  lookupUser(
    userId: string
  ): Promise<AuthUser | null>;
}

type CredentialSource =
  | "bearer"
  | "cookie";

interface SelectedCredential {
  token: string | null;
  source: CredentialSource;
}

function jsonResponse(
  body: unknown,
  status: number,
  additionalHeaders?: HeadersInit
): Response {
  const headers = new Headers(
    additionalHeaders
  );

  headers.set(
    "Cache-Control",
    "no-store"
  );

  headers.set(
    "Content-Type",
    "application/json; charset=utf-8"
  );

  return Response.json(
    body,
    {
      status,
      headers
    }
  );
}

function errorResponse(
  code: string,
  message: string,
  status: number,
  additionalHeaders?: HeadersInit
): Response {
  return jsonResponse(
    {
      error: {
        code,
        message
      }
    },
    status,
    additionalHeaders
  );
}

function isRecord(
  value: unknown
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: string[]
): boolean {
  const actual = Object.keys(value);

  return (
    actual.length === expected.length &&
    expected.every((key) =>
      Object.prototype.hasOwnProperty.call(
        value,
        key
      )
    )
  );
}

async function readJson(
  request: Request
): Promise<unknown | null> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function hasAllowedOrigin(
  request: Request,
  appUrl: string
): boolean {
  const origin = request.headers.get("origin");

  if (origin === null) {
    return true;
  }

  try {
    return (
      new URL(origin).origin ===
      new URL(appUrl).origin
    );
  } catch {
    return false;
  }
}

function readClientIp(
  request: Request
): string | null {
  // Only trust the Vercel-provided header.
  // Do not fall back to x-forwarded-for or x-real-ip.
  const value = request.headers.get(
    "x-vercel-forwarded-for"
  );

  if (value === null) {
    return null;
  }

  const candidate = value.trim();

  if (
    candidate.length === 0 ||
    isIP(candidate) === 0
  ) {
    return null;
  }

  return candidate;
}

function cookieName(
  appUrl: string
): string {
  return new URL(appUrl).protocol === "https:"
    ? "__Host-nexusvend_session"
    : "nexusvend_session";
}

function readCookie(
  request: Request,
  name: string
): string | null {
  const cookieHeader = request.headers.get(
    "cookie"
  );

  if (!cookieHeader) {
    return null;
  }

  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");

    if (separator < 0) {
      continue;
    }

    const key = part.slice(
      0,
      separator
    ).trim();

    if (key !== name) {
      continue;
    }

    return part.slice(
      separator + 1
    ).trim() || null;
  }

  return null;
}

function selectCredential(
  request: Request,
  appUrl: string
): SelectedCredential {
  const authorization = request.headers.get(
    "authorization"
  );

  // An Authorization header takes precedence over cookies.
  if (authorization !== null) {
    const match = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(
      authorization
    );

    return {
      token: match?.[1] ?? null,
      source: "bearer"
    };
  }

  return {
    token: readCookie(
      request,
      cookieName(appUrl)
    ),
    source: "cookie"
  };
}

function createSessionCookie(
  token: string,
  expiresAt: Date,
  appUrl: string
): string {
  const secure =
    new URL(appUrl).protocol === "https:";

  const name = cookieName(appUrl);

  const maxAge = Math.max(
    0,
    Math.floor(
      (expiresAt.getTime() - Date.now()) / 1000
    )
  );

  const attributes = [
    `${name}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
    `Expires=${expiresAt.toUTCString()}`
  ];

  if (secure) {
    attributes.push("Secure");
  }

  return attributes.join("; ");
}

function clearSessionCookie(
  appUrl: string
): string {
  const secure =
    new URL(appUrl).protocol === "https:";

  const attributes = [
    `${cookieName(appUrl)}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT"
  ];

  if (secure) {
    attributes.push("Secure");
  }

  return attributes.join("; ");
}

export function createAuthHandlers(
  dependencies: AuthHandlerDependencies
) {
  const {
    authService,
    appUrl,
    lookupUser
  } = dependencies;

  async function requestOtp(
    request: Request
  ): Promise<Response> {
    if (!hasAllowedOrigin(request, appUrl)) {
      return errorResponse(
        "forbidden_origin",
        "The request origin is not allowed.",
        403
      );
    }

    const body = await readJson(request);

    if (
      !isRecord(body) ||
      !hasExactKeys(body, ["phone"]) ||
      typeof body["phone"] !== "string"
    ) {
      return errorResponse(
        "invalid_request",
        "A valid request body is required.",
        400
      );
    }

    const {
      normalizeNigerianPhone
    } = await import(
      "@nexusvend/core/phone"
    );

    const phone = normalizeNigerianPhone(
      body["phone"]
    );

    if (phone === null) {
      return errorResponse(
        "invalid_phone",
        "Enter a valid Nigerian phone number.",
        400
      );
    }

    const result = await authService.requestOtp(
      phone,
      readClientIp(request)
    );

    if (result.ok) {
      return jsonResponse(
        {
          status: "sent"
        },
        202
      );
    }

    if (result.reason === "rate_limited") {
      const retryAfter = String(
        Math.max(
          1,
          Math.ceil(result.retryAfterSeconds)
        )
      );

      return errorResponse(
        "rate_limited",
        "Please wait before requesting another code.",
        429,
        {
          "Retry-After": retryAfter
        }
      );
    }

    return errorResponse(
      "delivery_failed",
      "The verification code could not be delivered. Please try again later.",
      503
    );
  }

  async function verifyOtp(
    request: Request
  ): Promise<Response> {
    if (!hasAllowedOrigin(request, appUrl)) {
      return errorResponse(
        "forbidden_origin",
        "The request origin is not allowed.",
        403
      );
    }

    const body = await readJson(request);

    if (
      !isRecord(body) ||
      !hasExactKeys(
        body,
        ["phone", "code", "clientType"]
      ) ||
      typeof body["phone"] !== "string" ||
      typeof body["code"] !== "string" ||
      !/^\d{6}$/.test(body["code"]) ||
      (
        body["clientType"] !== "web" &&
        body["clientType"] !== "mobile"
      )
    ) {
      return errorResponse(
        "invalid_request",
        "A valid phone number, six-digit code, and client type are required.",
        400
      );
    }

    const {
      normalizeNigerianPhone
    } = await import(
      "@nexusvend/core/phone"
    );

    const phone = normalizeNigerianPhone(
      body["phone"]
    );

    if (phone === null) {
      return errorResponse(
        "invalid_phone",
        "Enter a valid Nigerian phone number.",
        400
      );
    }

    const result = await authService.verifyOtp({
      phone,
      code: body["code"],
      clientType: body["clientType"]
    });

    if (!result.ok) {
      return errorResponse(
        "invalid_or_expired_code",
        "The verification code is invalid or has expired.",
        401
      );
    }

    const user = {
      id: result.user.id,
      phone: result.user.phone
    };

    if (body["clientType"] === "mobile") {
      return jsonResponse(
        {
          user,
          token: result.session.token,
          expiresAt: result.session.expiresAt.toISOString()
        },
        200
      );
    }

    return jsonResponse(
      {
        user
      },
      200,
      {
        "Set-Cookie": createSessionCookie(
          result.session.token,
          result.session.expiresAt,
          appUrl
        )
      }
    );
  }

  async function me(
    request: Request
  ): Promise<Response> {
    const credential = selectCredential(
      request,
      appUrl
    );

    if (!credential.token) {
      return errorResponse(
        "unauthenticated",
        "Authentication is required.",
        401
      );
    }

    const session = await authService.authenticate(
      credential.token
    );

    if (!session) {
      return errorResponse(
        "unauthenticated",
        "Authentication is required.",
        401
      );
    }

    const user = await lookupUser(
      session.userId
    );

    if (!user) {
      return errorResponse(
        "unauthenticated",
        "Authentication is required.",
        401
      );
    }

    return jsonResponse(
      {
        user: {
          id: user.id,
          phone: user.phone,
          createdAt: user.createdAt.toISOString()
        }
      },
      200
    );
  }

  async function logout(
    request: Request
  ): Promise<Response> {
    if (!hasAllowedOrigin(request, appUrl)) {
      return errorResponse(
        "forbidden_origin",
        "The request origin is not allowed.",
        403
      );
    }

    const credential = selectCredential(
      request,
      appUrl
    );

    if (!credential.token) {
      return errorResponse(
        "unauthenticated",
        "Authentication is required.",
        401
      );
    }

    const session = await authService.authenticate(
      credential.token
    );

    if (!session) {
      return errorResponse(
        "unauthenticated",
        "Authentication is required.",
        401
      );
    }

    await authService.revokeSession(
      session.sessionId
    );

    const headers = new Headers();

    if (credential.source === "cookie") {
      headers.set(
        "Set-Cookie",
        clearSessionCookie(appUrl)
      );
    }

    return jsonResponse(
      {
        status: "ok"
      },
      200,
      headers
    );
  }

  return {
    requestOtp,
    verifyOtp,
    me,
    logout
  };
}