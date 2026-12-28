
export type EnvSource = Record<string, string | undefined>;

export type NodeEnvironment =
  | "development"
  | "test"
  | "production";

export type OtpDelivery = "dev_outbox";

export interface ParsedEnv {
  NODE_ENV: NodeEnvironment;
  APP_URL: string;
  DATABASE_URL: string;
  AUTH_SECRET: string;
  OTP_DELIVERY: OtpDelivery;
}

interface ValidationIssue {
  variable: string;
  reason: string;
}

export class EnvValidationError extends Error {
  public readonly variables: string[];

  constructor(issues: ValidationIssue[]) {
    const details = issues
      .map(({ variable, reason }) => `${variable}: ${reason}`)
      .join("; ");

    super(`Environment validation failed: ${details}`);

    this.name = "EnvValidationError";

    this.variables = [
      ...new Set(issues.map((issue) => issue.variable))
    ];
  }
}

function isValidDatabaseUrl(value: string): boolean {
  try {
    const parsedUrl = new URL(value);

    const validProtocol =
      parsedUrl.protocol === "postgres:" ||
      parsedUrl.protocol === "postgresql:";

    return (
      validProtocol &&
      parsedUrl.hostname.length > 0 &&
      parsedUrl.pathname.length > 1
    );
  } catch {
    return false;
  }
}

export function parseEnv(source: EnvSource): ParsedEnv {
  const issues: ValidationIssue[] = [];

  const nodeEnv = source["NODE_ENV"];
  const appUrl = source["APP_URL"];
  const databaseUrl = source["DATABASE_URL"];
  const authSecret = source["AUTH_SECRET"];
  const otpDelivery = source["OTP_DELIVERY"];

  const allowedEnvironments: readonly string[] = [
    "development",
    "test",
    "production"
  ];

  if (!nodeEnv) {
    issues.push({
      variable: "NODE_ENV",
      reason: "is required"
    });
  } else if (!allowedEnvironments.includes(nodeEnv)) {
    issues.push({
      variable: "NODE_ENV",
      reason: "must be development, test, or production"
    });
  }

  if (!appUrl) {
    issues.push({
      variable: "APP_URL",
      reason: "is required"
    });
  } else {
    try {
      const parsedUrl = new URL(appUrl);

      if (
        parsedUrl.protocol !== "http:" &&
        parsedUrl.protocol !== "https:"
      ) {
        issues.push({
          variable: "APP_URL",
          reason: "must use HTTP or HTTPS"
        });
      }
    } catch {
      issues.push({
        variable: "APP_URL",
        reason: "must be a valid HTTP or HTTPS URL"
      });
    }
  }

  if (!databaseUrl) {
    issues.push({
      variable: "DATABASE_URL",
      reason: "is required"
    });
  } else if (!isValidDatabaseUrl(databaseUrl)) {
    issues.push({
      variable: "DATABASE_URL",
      reason: "must be a valid PostgreSQL URL with a hostname and database name"
    });
  }

  if (!authSecret) {
    issues.push({
      variable: "AUTH_SECRET",
      reason: "is required"
    });
  } else if (authSecret.length < 32) {
    issues.push({
      variable: "AUTH_SECRET",
      reason: "must contain at least 32 characters"
    });
  }

  if (!otpDelivery) {
    issues.push({
      variable: "OTP_DELIVERY",
      reason: "is required"
    });
  } else if (otpDelivery !== "dev_outbox") {
    issues.push({
      variable: "OTP_DELIVERY",
      reason: "must be dev_outbox"
    });
  } else if (nodeEnv === "production") {
    issues.push({
      variable: "OTP_DELIVERY",
      reason: "dev_outbox is not permitted in production"
    });
  }

  if (issues.length > 0) {
    throw new EnvValidationError(issues);
  }

  return {
    NODE_ENV: nodeEnv as NodeEnvironment,
    APP_URL: appUrl as string,
    DATABASE_URL: databaseUrl as string,
    AUTH_SECRET: authSecret as string,
    OTP_DELIVERY: otpDelivery as OtpDelivery
  };
}
