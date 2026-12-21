import {
  describe,
  expect,
  it
} from "vitest";

import {
  EnvValidationError,
  parseEnv
} from "./env.js";

describe("parseEnv", () => {
  it("accepts valid environment variables", () => {
    const result = parseEnv({
      NODE_ENV: "development",
      APP_URL: "http://localhost:3000"
    });

    expect(result).toEqual({
      NODE_ENV: "development",
      APP_URL: "http://localhost:3000"
    });
  });

  it("accepts HTTPS URLs", () => {
    const result = parseEnv({
      NODE_ENV: "production",
      APP_URL: "https://example.com"
    });

    expect(result.APP_URL).toBe("https://example.com");
  });

  it("rejects missing APP_URL", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "development"
      })
    ).toThrow(EnvValidationError);

    try {
      parseEnv({
        NODE_ENV: "development"
      });
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);

      expect((error as Error).message).toContain("APP_URL");
    }
  });

  it("rejects invalid APP_URL", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "development",
        APP_URL: "not-a-valid-url"
      })
    ).toThrow(EnvValidationError);
  });

  it("rejects non-HTTP protocols", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "development",
        APP_URL: "ftp://example.com"
      })
    ).toThrow(EnvValidationError);
  });

  it("rejects invalid NODE_ENV", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "staging",
        APP_URL: "http://localhost:3000"
      })
    ).toThrow(EnvValidationError);
  });

  it("does not include rejected values in error messages", () => {
  const rejectedValue = "not-a-valid-url-secret-value";
  const rejectedNodeEnv = "invalid-secret-environment";

  try {
    parseEnv({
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
});