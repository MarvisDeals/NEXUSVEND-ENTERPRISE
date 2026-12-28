import {
  describe,
  expect,
  it
} from "vitest";

import {
  OTP_RESEND_COOLDOWN_SECONDS,
  OTP_MAX_SENDS_PER_IP_PER_HOUR,
  decideOtpRequest,
} from "./auth-policy.js";
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const now = 1_800_000_000_000;

describe("decideOtpRequest", () => {
  it("allows a request when there are no previous sends", () => {
    expect(
      decideOtpRequest({
        now,
        phoneSendTimes: [],
        ipSendTimes: []
      })
    ).toEqual({
      allowed: true
    });
  });

  it("allows a request when the IP is unknown", () => {
    expect(
      decideOtpRequest({
        now,
        phoneSendTimes: [],
        ipSendTimes: null
      })
    ).toEqual({
      allowed: true
    });
  });

  it("blocks a request inside the 60-second cooldown", () => {
    const result = decideOtpRequest({
      now,
      phoneSendTimes: [now - 59 * SECOND],
      ipSendTimes: []
    });

    expect(result).toEqual({
      allowed: false,
      reason: "cooldown",
      retryAfterSeconds: 1
    });
  });

  it("allows a request exactly at the 60-second boundary", () => {
    expect(
      decideOtpRequest({
        now,
        phoneSendTimes: [
          now - OTP_RESEND_COOLDOWN_SECONDS * SECOND
        ],
        ipSendTimes: []
      })
    ).toEqual({
      allowed: true
    });
  });

  it("allows the fifth phone send when no cooldown applies", () => {
    const phoneSendTimes = [
      now - 5 * MINUTE,
      now - 4 * MINUTE,
      now - 3 * MINUTE,
      now - 2 * MINUTE
    ];

    expect(
      decideOtpRequest({
        now,
        phoneSendTimes,
        ipSendTimes: []
      })
    ).toEqual({
      allowed: true
    });
  });

  it("blocks the sixth phone send within one hour", () => {
    const phoneSendTimes = [
      now - 10 * MINUTE,
      now - 9 * MINUTE,
      now - 8 * MINUTE,
      now - 7 * MINUTE,
      now - 2 * MINUTE
    ];

    expect(
      decideOtpRequest({
        now,
        phoneSendTimes,
        ipSendTimes: []
      })
    ).toEqual({
      allowed: false,
      reason: "phone_hourly_limit",
      retryAfterSeconds: 50 * 60
    });
  });

  it("allows a new send after the oldest phone send leaves the hour", () => {
    const phoneSendTimes = [
      now - HOUR,
      now - 50 * MINUTE,
      now - 40 * MINUTE,
      now - 30 * MINUTE,
      now - 20 * MINUTE
    ];

    expect(
      decideOtpRequest({
        now,
        phoneSendTimes,
        ipSendTimes: []
      })
    ).toEqual({
      allowed: true
    });
  });

  it("blocks when the IP has reached its hourly limit", () => {
    const ipSendTimes = Array.from(
      { length: OTP_MAX_SENDS_PER_IP_PER_HOUR },
      (_, index) => now - (index + 2) * MINUTE
    );

    expect(
      decideOtpRequest({
        now,
        phoneSendTimes: [],
        ipSendTimes
      })
    ).toMatchObject({
      allowed: false,
      reason: "ip_hourly_limit"
    });
  });

  it("allows the twentieth IP send when only nineteen exist", () => {
    const ipSendTimes = Array.from(
      { length: OTP_MAX_SENDS_PER_IP_PER_HOUR - 1 },
      (_, index) => now - (index + 2) * MINUTE
    );

    expect(
      decideOtpRequest({
        now,
        phoneSendTimes: [],
        ipSendTimes
      })
    ).toEqual({
      allowed: true
    });
  });

  it("skips only the IP limit when IP is null", () => {
    const phoneSendTimes: number[] = [];

    expect(
      decideOtpRequest({
        now,
        phoneSendTimes,
        ipSendTimes: null
      })
    ).toEqual({
      allowed: true
    });
  });

  it("calculates the IP retry time from the oldest send", () => {
    const ipSendTimes = Array.from(
      { length: OTP_MAX_SENDS_PER_IP_PER_HOUR },
      (_, index) => now - (index + 2) * MINUTE
    );

    const result = decideOtpRequest({
      now,
      phoneSendTimes: [],
      ipSendTimes
    });

    expect(result).toMatchObject({
      allowed: false,
      reason: "ip_hourly_limit",
      retryAfterSeconds: 39 * 60
    });
  });

  it("handles unsorted phone timestamps", () => {
    const result = decideOtpRequest({
      now,
      phoneSendTimes: [
        now - 2 * MINUTE,
        now - 10 * MINUTE,
        now - 4 * MINUTE,
        now - 8 * MINUTE,
        now - 6 * MINUTE
      ],
      ipSendTimes: []
    });

    expect(result).toMatchObject({
      allowed: false,
      reason: "phone_hourly_limit"
    });
  });

  it("ignores timestamps outside the previous hour", () => {
    expect(
      decideOtpRequest({
        now,
        phoneSendTimes: [
          now - HOUR - SECOND,
          now - 2 * HOUR
        ],
        ipSendTimes: []
      })
    ).toEqual({
      allowed: true
    });
  });

  it("ignores future timestamps", () => {
    expect(
      decideOtpRequest({
        now,
        phoneSendTimes: [now + SECOND],
        ipSendTimes: []
      })
    ).toEqual({
      allowed: true
    });
  });

  it("never returns a retry time below one second", () => {
    const result = decideOtpRequest({
      now,
      phoneSendTimes: [
        now - HOUR + 1,
        now - 50 * MINUTE,
        now - 40 * MINUTE,
        now - 30 * MINUTE,
        now - 20 * MINUTE
      ],
      ipSendTimes: []
    });

    expect(result).toMatchObject({
      allowed: false,
      reason: "phone_hourly_limit",
      retryAfterSeconds: 1
    });
  });

  it("rejects an invalid current timestamp", () => {
    expect(() =>
      decideOtpRequest({
        now: Number.NaN,
        phoneSendTimes: [],
        ipSendTimes: []
      })
    ).toThrow(TypeError);
  });
});