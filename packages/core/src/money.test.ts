import {
  describe,
  expect,
  it
} from "vitest";

import {
  addKobo,
  assertKobo,
  KoboError,
  subKobo
} from "./money.js";

describe("assertKobo", () => {
  it("accepts valid integer kobo values", () => {
    expect(assertKobo(100)).toBe(100);
    expect(assertKobo(50000)).toBe(50000);
  });

  it("accepts zero", () => {
    expect(assertKobo(0)).toBe(0);
  });

  it("rejects floating-point values", () => {
    expect(() => assertKobo(10.5)).toThrow(KoboError);
  });

  it("rejects NaN", () => {
    expect(() => assertKobo(NaN)).toThrow(KoboError);
  });

  it("rejects Infinity", () => {
    expect(() => assertKobo(Infinity)).toThrow(KoboError);
  });

  it("rejects negative values", () => {
    expect(() => assertKobo(-1)).toThrow(KoboError);
  });

  it("rejects unsafe integers", () => {
    expect(() =>
      assertKobo(Number.MAX_SAFE_INTEGER + 1)
    ).toThrow(KoboError);
  });
});

describe("addKobo", () => {
  it("adds two valid Kobo values", () => {
    const result = addKobo(
      assertKobo(100),
      assertKobo(200)
    );

    expect(result).toBe(300);
  });

  it("supports zero", () => {
    expect(
      addKobo(
        assertKobo(0),
        assertKobo(0)
      )
    ).toBe(0);
  });

  it("rejects overflow", () => {
    expect(() =>
      addKobo(
        assertKobo(Number.MAX_SAFE_INTEGER),
        assertKobo(1)
      )
    ).toThrow(KoboError);
  });

  it("validates runtime inputs", () => {
    expect(() =>
      addKobo(
        -1 as ReturnType<typeof assertKobo>,
        assertKobo(1)
      )
    ).toThrow(KoboError);
  });
});

describe("subKobo", () => {
  it("subtracts valid Kobo values", () => {
    const result = subKobo(
      assertKobo(500),
      assertKobo(200)
    );

    expect(result).toBe(300);
  });

  it("supports a zero result", () => {
    expect(
      subKobo(
        assertKobo(100),
        assertKobo(100)
      )
    ).toBe(0);
  });

  it("rejects negative results", () => {
    expect(() =>
      subKobo(
        assertKobo(100),
        assertKobo(200)
      )
    ).toThrow(KoboError);
  });

  it("rejects invalid runtime inputs", () => {
    expect(() =>
      subKobo(
        100 as ReturnType<typeof assertKobo>,
        -1 as ReturnType<typeof assertKobo>
      )
    ).toThrow(KoboError);
  });
});