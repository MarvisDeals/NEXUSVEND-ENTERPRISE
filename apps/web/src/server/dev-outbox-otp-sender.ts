import {
  mkdir,
  writeFile
} from "node:fs/promises";

import {
  dirname,
  resolve
} from "node:path";

import {
  fileURLToPath
} from "node:url";

import type {
  OtpSender
} from "@nexusvend/services/otp-sender";

const moduleDirectory = dirname(
  fileURLToPath(import.meta.url)
);

// This resolves from apps/web/src/server to the
// repository root. It does not depend on process.cwd().
const outboxPath = resolve(
  moduleDirectory,
  "../../../../.dev-outbox/last-otp.txt"
);

export class DevOutboxOtpSender implements OtpSender {
  constructor(nodeEnv: string) {
    if (nodeEnv !== "development") {
      throw new Error(
        "DevOutboxOtpSender is only available in development."
      );
    }
  }

  async send(
    phone: string,
    code: string
  ): Promise<void> {
    await mkdir(
      dirname(outboxPath),
      { recursive: true }
    );

    await writeFile(
      outboxPath,
      `Phone: ${phone}\nCode: ${code}\n`,
      {
        encoding: "utf8",
        mode: 0o600
      }
    );
  }
}