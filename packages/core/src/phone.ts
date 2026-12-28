const NIGERIAN_LOCAL_PHONE_PATTERN = /^0[789][0-9]{9}$/;
const NIGERIAN_NATIONAL_PHONE_PATTERN = /^234[789][0-9]{9}$/;
const NIGERIAN_E164_PHONE_PATTERN = /^\+234[789][0-9]{9}$/;

const INVALID_PHONE_MASK = "+234******XXXX";

export function normalizeNigerianPhone(
  input: string
): string | null {
  try {
    if (typeof input !== "string") {
      return null;
    }

    const normalized = input
      .trim()
      .replace(/[\s\-()]/g, "");

    if (NIGERIAN_LOCAL_PHONE_PATTERN.test(normalized)) {
      return `+234${normalized.slice(1)}`;
    }

    if (
      NIGERIAN_NATIONAL_PHONE_PATTERN.test(normalized)
    ) {
      return `+${normalized}`;
    }

    if (NIGERIAN_E164_PHONE_PATTERN.test(normalized)) {
      return normalized;
    }

    return null;
  } catch {
    return null;
  }
}

export function maskPhone(e164: string): string {
  try {
    if (
      typeof e164 !== "string" ||
      !NIGERIAN_E164_PHONE_PATTERN.test(e164)
    ) {
      return INVALID_PHONE_MASK;
    }

    return `+234******${e164.slice(-4)}`;
  } catch {
    return INVALID_PHONE_MASK;
  }
}