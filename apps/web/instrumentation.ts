import {
  EnvValidationError,
  parseEnv
} from "@nexusvend/schemas";

export async function register(): Promise<void> {
  if (process.env["NEXT_RUNTIME"] !== "nodejs") {
    return;
  }

  try {
    parseEnv(process.env);
  } catch (error) {
    if (error instanceof EnvValidationError) {
      throw new Error(
        `NexusVend startup configuration error. ${error.message}`
      );
    }

    throw error;
  }
}