export const OTP_LENGTH = 6;

export const OTP_TTL_SECONDS = 300;

export const OTP_MAX_ATTEMPTS = 5;

export const OTP_RESEND_COOLDOWN_SECONDS = 60;

export const OTP_MAX_SENDS_PER_PHONE_PER_HOUR = 5;

export const OTP_MAX_SENDS_PER_IP_PER_HOUR = 20;

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

const SECOND_IN_MILLISECONDS = 1_000;
const HOUR_IN_MILLISECONDS = 60 * 60 * SECOND_IN_MILLISECONDS;

export type OtpRequestLimitReason =
  | "cooldown"
  | "phone_hourly_limit"
  | "ip_hourly_limit";

export interface DecideOtpRequestInput {
  /**
   * Current Unix timestamp in milliseconds.
   */
  now: number;

  /**
   * Unix timestamps in milliseconds for previous sends
   * to this phone number.
   */
  phoneSendTimes: readonly number[];

  /**
   * Unix timestamps in milliseconds for previous sends
   * from this IP address.
   *
   * null means that the request has no trusted IP value.
   */
  ipSendTimes: readonly number[] | null;
}

export type DecideOtpRequestResult =
  | {
      allowed: true;
    }
  | {
      allowed: false;
      reason: OtpRequestLimitReason;
      retryAfterSeconds: number;
    };

function retryAfterSeconds(
  eventTimestamp: number,
  windowMilliseconds: number,
  now: number
): number {
  const remainingMilliseconds =
    eventTimestamp + windowMilliseconds - now;

  return Math.max(
    1,
    Math.ceil(
      remainingMilliseconds / SECOND_IN_MILLISECONDS
    )
  );
}

function getOldestTimestamp(
  timestamps: readonly number[]
): number {
  return Math.min(...timestamps);
}

function getLatestTimestamp(
  timestamps: readonly number[]
): number {
  return Math.max(...timestamps);
}

function getRecentTimestamps(
  timestamps: readonly number[],
  now: number
): number[] {
  const earliestAllowed =
    now - HOUR_IN_MILLISECONDS;

  return timestamps.filter(
    (timestamp) =>
      Number.isFinite(timestamp) &&
      timestamp > earliestAllowed &&
      timestamp <= now
  );
}

export function decideOtpRequest(
  input: DecideOtpRequestInput
): DecideOtpRequestResult {
  const {
    now,
    phoneSendTimes,
    ipSendTimes
  } = input;

  if (!Number.isFinite(now)) {
    throw new TypeError(
      "now must be a finite Unix timestamp in milliseconds."
    );
  }

  const recentPhoneSends = getRecentTimestamps(
    phoneSendTimes,
    now
  );

  const latestPhoneSend = recentPhoneSends.length > 0
    ? getLatestTimestamp(recentPhoneSends)
    : null;

  if (latestPhoneSend !== null) {
    const cooldownEndsAt =
      latestPhoneSend +
      OTP_RESEND_COOLDOWN_SECONDS *
        SECOND_IN_MILLISECONDS;

    if (now < cooldownEndsAt) {
      return {
        allowed: false,
        reason: "cooldown",
        retryAfterSeconds: retryAfterSeconds(
          latestPhoneSend,
          OTP_RESEND_COOLDOWN_SECONDS *
            SECOND_IN_MILLISECONDS,
          now
        )
      };
    }
  }

  if (
    recentPhoneSends.length >=
    OTP_MAX_SENDS_PER_PHONE_PER_HOUR
  ) {
    return {
      allowed: false,
      reason: "phone_hourly_limit",
      retryAfterSeconds: retryAfterSeconds(
        getOldestTimestamp(recentPhoneSends),
        HOUR_IN_MILLISECONDS,
        now
      )
    };
  }

  if (ipSendTimes !== null) {
    const recentIpSends = getRecentTimestamps(
      ipSendTimes,
      now
    );

    if (
      recentIpSends.length >=
      OTP_MAX_SENDS_PER_IP_PER_HOUR
    ) {
      return {
        allowed: false,
        reason: "ip_hourly_limit",
        retryAfterSeconds: retryAfterSeconds(
          getOldestTimestamp(recentIpSends),
          HOUR_IN_MILLISECONDS,
          now
        )
      };
    }
  }

  return {
    allowed: true
  };
}