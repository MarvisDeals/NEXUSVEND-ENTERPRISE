
import type {
  OtpSender
} from "../otp-sender.js";

export interface SentOtp {
  phone: string;
  code: string;
}

export class FakeOtpSender implements OtpSender {
  readonly sent: SentOtp[] = [];

  shouldFail = false;

  async send(
    phone: string,
    code: string
  ): Promise<void> {
    if (this.shouldFail) {
      throw new Error("OTP delivery failed.");
    }

    this.sent.push({
      phone,
      code
    });
  }

  clear(): void {
    this.sent.length = 0;
  }
}
