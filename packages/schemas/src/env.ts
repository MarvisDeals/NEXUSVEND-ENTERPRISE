export type EnvSource = Record<string, string | undefined>;

export type NodeEnvironment =
  | "development"
  | "test"
  | "production";

export interface ParsedEnv {
  NODE_ENV: NodeEnvironment;
  APP_URL: string;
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

export function parseEnv(source: EnvSource): ParsedEnv {
  const issues: ValidationIssue[] = [];

  const nodeEnv = source["NODE_ENV"];
  const appUrl = source["APP_URL"];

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

  if (issues.length > 0) {
    throw new EnvValidationError(issues);
  }

  return {
    NODE_ENV: nodeEnv as NodeEnvironment,
    APP_URL: appUrl as string
  };
}