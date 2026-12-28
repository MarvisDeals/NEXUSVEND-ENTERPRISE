import {
  describe,
  expect,
  it
} from "vitest";

import {
  EnvValidationError,
  parseEnv
} from "./env.js";

const validDevelopmentEnv = {
  NODE_ENV: "development",
  APP_URL: "http://localhost:3000",
  DATABASE_URL:
    "postgresql://postgres:postgres@localhost:5432/nexusvend_dev",
  AUTH_SECRET: "a".repeat(40),
  OTP_DELIVERY: "dev_outbox"
};

describe("parseEnv", () => {
  it("accepts valid environment variables", () => {
    const result = parseEnv(validDevelopmentEnv);

    expect(result).toEqual(validDevelopmentEnv);
  });

  it("accepts HTTPS URLs", () => {
    const result = parseEnv({
      ...validDevelopmentEnv,
      NODE_ENV: "development",
      APP_URL: "https://example.com"
    });

    expect(result.APP_URL).toBe("https://example.com");
  });

  it("accepts postgres protocol URLs", () => {
    const result = parseEnv({
      ...validDevelopmentEnv,
      DATABASE_URL:
        "postgres://postgres:postgres@localhost:5432/nexusvend_dev"
    });

    expect(result.DATABASE_URL).toContain("postgres://");
  });

  it("rejects missing APP_URL", () => {
    expect(() =>
      parseEnv({
        ...validDevelopmentEnv,
        APP_URL: undefined
      })
    ).toThrow(EnvValidationError);

    try {
      parseEnv({
        ...validDevelopmentEnv,
        APP_URL: undefined
      });
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect((error as Error).message).toContain("APP_URL");
    }
  });

  it("rejects invalid APP_URL", () => {
    expect(() =>
      parseEnv({
        ...validDevelopmentEnv,
        APP_URL: "not-a-valid-url"
      })
    ).toThrow(EnvValidationError);
  });

  it("rejects non-HTTP protocols", () => {
    expect(() =>
      parseEnv({
        ...validDevelopmentEnv,
        APP_URL: "ftp://example.com"
      })
    ).toThrow(EnvValidationError);
  });

  it("rejects invalid NODE_ENV", () => {
    expect(() =>
      parseEnv({
        ...validDevelopmentEnv,
        NODE_ENV: "staging"
      })
    ).toThrow(EnvValidationError);
  });

  it("rejects a missing DATABASE_URL", () => {
    expect(() =>
      parseEnv({
        ...validDevelopmentEnv,
        DATABASE_URL: undefined
      })
    ).toThrow(EnvValidationError);
  });

  it("rejects a non-PostgreSQL DATABASE_URL", () => {
    expect(() =>
      parseEnv({
        ...validDevelopmentEnv,
        DATABASE_URL: "https://example.com/database"
      })
    ).toThrow(EnvValidationError);
  });

  it("rejects a malformed DATABASE_URL", () => {
    expect(() =>
      parseEnv({
        ...validDevelopmentEnv,
        DATABASE_URL: "postgresql://"
      })
    ).toThrow(EnvValidationError);
  });

  it("rejects a missing AUTH_SECRET", () => {
    expect(() =>
      parseEnv({
        ...validDevelopmentEnv,
        AUTH_SECRET: undefined
      })
    ).toThrow(EnvValidationError);
  });

  it("rejects an AUTH_SECRET shorter than 32 characters", () => {
    expect(() =>
      parseEnv({
        ...validDevelopmentEnv,
        AUTH_SECRET: "short-secret"
      })
    ).toThrow(EnvValidationError);
  });

  it("rejects a missing OTP_DELIVERY", () => {
    expect(() =>
      parseEnv({
        ...validDevelopmentEnv,
        OTP_DELIVERY: undefined
      })
    ).toThrow(EnvValidationError);
  });

  it("rejects an unsupported OTP_DELIVERY value", () => {
    expect(() =>
      parseEnv({
        ...validDevelopmentEnv,
        OTP_DELIVERY: "sms"
      })
    ).toThrow(EnvValidationError);
  });

  it("rejects dev_outbox in production", () => {
    try {
      parseEnv({
        ...validDevelopmentEnv,
        NODE_ENV: "production"
      });

      throw new Error("Expected validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);

      const message = (error as Error).message;

      expect(message).toContain("OTP_DELIVERY");
      expect(message).toContain(
        "dev_outbox is not permitted in production"
      );
    }
  });

  it("does not include rejected values in error messages", () => {
    const rejectedValue = "not-a-valid-url-secret-value";
    const rejectedNodeEnv = "invalid-secret-environment";

    try {
      parseEnv({
        ...validDevelopmentEnv,
        NODE_ENV: rejectedNodeEnv,
        APP_URL: rejectedValue
      });

      throw new Error("Expected validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);

      const message = (error as Error).message;

      expect(message).toContain("NODE_ENV");
      expect(message).toContain("APP_URL");

      expect(message).not.toContain(rejectedValue);
      expect(message).not.toContain(rejectedNodeEnv);
    }
  });

  it("never includes AUTH_SECRET in validation errors", () => {
    const secret = "AUTH_SECRET_VALUE_MUST_NEVER_APPEAR_123456";

    try {
      parseEnv({
        ...validDevelopmentEnv,
        AUTH_SECRET: secret,
        DATABASE_URL: "invalid-database-url"
      });

      throw new Error("Expected validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);

      const message = (error as Error).message;

      expect(message).toContain("DATABASE_URL");
      expect(message).not.toContain(secret);
    }
  });

  it("never includes the DATABASE_URL password in validation errors", () => {
    const password = "DATABASE_PASSWORD_MUST_NEVER_APPEAR";
    const databaseUrl =
      `postgresql://postgres:${password}@localhost:5432/db`;

    try {
      parseEnv({
        ...validDevelopmentEnv,
        DATABASE_URL: databaseUrl,
        AUTH_SECRET: "short"
      });

      throw new Error("Expected validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);

      const message = (error as Error).message;

      expect(message).toContain("AUTH_SECRET");
      expect(message).not.toContain(databaseUrl);
      expect(message).not.toContain(password);
    }
  });

  it("lists variable names without rejected secret values", () => {
    const secret = "DO_NOT_LEAK_THIS_AUTH_SECRET_123456789";

    try {
      parseEnv({
        ...validDevelopmentEnv,
        AUTH_SECRET: secret,
        OTP_DELIVERY: "unsupported-private-value"
      });

      throw new Error("Expected validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);

      const validationError = error as EnvValidationError;

      expect(validationError.variables).toContain("OTP_DELIVERY");
      expect(validationError.variables).not.toContain(secret);
      expect(validationError.message).not.toContain(secret);
    }
  });
});