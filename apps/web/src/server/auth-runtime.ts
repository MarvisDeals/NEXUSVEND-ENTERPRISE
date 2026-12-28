import {
  createDb
} from "@nexusvend/db";

import {
  createAuthService
} from "@nexusvend/services";

import {
  parseEnv
} from "@nexusvend/schemas";

import {
  createAuthHandlers
} from "./auth-handlers";

import {
  DevOutboxOtpSender
} from "./dev-outbox-otp-sender";

import type {
  createAuthHandlers as AuthHandlersFactory
} from "./auth-handlers";

type AuthHandlers = ReturnType<
  typeof AuthHandlersFactory
>;

const globalForNexusVend = globalThis as typeof globalThis & {
  __nexusVendAuthHandlers?: AuthHandlers;
};

export function getAuthHandlers(): AuthHandlers {
  if (globalForNexusVend.__nexusVendAuthHandlers) {
    return globalForNexusVend.__nexusVendAuthHandlers;
  }

  const env = parseEnv(process.env);

  const database = createDb(
    env.DATABASE_URL
  );

  const otpSender = new DevOutboxOtpSender(
    env.NODE_ENV
  );

  const authService = createAuthService({
    db: database.db,
    otpSender,
    authSecret: env.AUTH_SECRET
  });

  const handlers = createAuthHandlers({
    authService,
    appUrl: env.APP_URL,

    lookupUser: database.findUserById
  });

  globalForNexusVend.__nexusVendAuthHandlers =
    handlers;

  return handlers;
}