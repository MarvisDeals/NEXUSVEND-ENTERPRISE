import {
  describe,
  expect,
  it
} from "vitest";

import {
  maskPhone,
  normalizeNigerianPhone
} from "./phone.js";

describe("normalizeNigerianPhone", () => {
  it("normalizes a local Nigerian number", () => {
    expect(
      normalizeNigerianPhone("08012345678")
    ).toBe("+2348012345678");
  });

  it("normalizes a national-format number", () => {
    expect(
      normalizeNigerianPhone("2348012345678")
    ).toBe("+2348012345678");
  });

  it("accepts an E.164 Nigerian number", () => {
    expect(
      normalizeNigerianPhone("+2348012345678")
    ).toBe("+2348012345678");
  });

  it("accepts all supported Nigerian mobile prefixes", () => {
    expect(normalizeNigerianPhone("07012345678"))
      .toBe("+2347012345678");

    expect(normalizeNigerianPhone("08012345678"))
      .toBe("+2348012345678");

    expect(normalizeNigerianPhone("09012345678"))
      .toBe("+2349012345678");
  });

  it("trims surrounding whitespace", () => {
    expect(
      normalizeNigerianPhone("  08012345678  ")
    ).toBe("+2348012345678");
  });

  it("removes supported formatting characters", () => {
    expect(
      normalizeNigerianPhone("(080) 1234-5678")
    ).toBe("+2348012345678");
  });

  it("removes formatting from international input", () => {
    expect(
      normalizeNigerianPhone("+234 801-234-5678")
    ).toBe("+2348012345678");
  });

  it("rejects a ten-digit number with an unsupported prefix", () => {
    expect(
      normalizeNigerianPhone("6012345678")
    ).toBeNull();
  });

  it("rejects a local number with an unsupported prefix", () => {
    expect(
      normalizeNigerianPhone("06012345678")
    ).toBeNull();
  });

  it("rejects numbers that are too short", () => {
    expect(
      normalizeNigerianPhone("0801234567")
    ).toBeNull();
  });

  it("rejects numbers that are too long", () => {
    expect(
      normalizeNigerianPhone("080123456789")
    ).toBeNull();
  });

  it("rejects an unsupported country code", () => {
    expect(
      normalizeNigerianPhone("+448012345678")
    ).toBeNull();
  });

  it("rejects alphabetic characters", () => {
    expect(
      normalizeNigerianPhone("08012ABC678")
    ).toBeNull();
  });

  it("rejects an empty string", () => {
    expect(normalizeNigerianPhone("")).toBeNull();
  });

  it("rejects whitespace-only input", () => {
    expect(normalizeNigerianPhone("   ")).toBeNull();
  });

  it("rejects very long input without throwing", () => {
    expect(
      normalizeNigerianPhone("0".repeat(100_000))
    ).toBeNull();
  });
});

describe("maskPhone", () => {
  it("masks a valid Nigerian E.164 phone number", () => {
    expect(
      maskPhone("+2348012345678")
    ).toBe("+234******5678");
  });

  it("returns the fixed placeholder for malformed input", () => {
    expect(maskPhone("not-a-phone"))
      .toBe("+234******XXXX");
  });

  it("returns the fixed placeholder for a foreign number", () => {
    expect(maskPhone("+448012345678"))
      .toBe("+234******XXXX");
  });

  it("returns the fixed placeholder for an empty value", () => {
    expect(maskPhone(""))
      .toBe("+234******XXXX");
  });

  it("does not throw for very long input", () => {
    expect(maskPhone("x".repeat(100_000)))
      .toBe("+234******XXXX");
  });
});