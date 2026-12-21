import {
  describe,
  expect,
  it
} from "vitest";

import { GET } from "./route";

describe("GET /api/health", () => {
  it("returns HTTP 200", () => {
    const response = GET();

    expect(response.status).toBe(200);
  });

  it("returns the correct JSON body shape", async () => {
    const response = GET();

    const body: unknown = await response.json();

    expect(body).toEqual(
      expect.objectContaining({
        status: "ok",
        time: expect.any(String)
      })
    );

    expect(Object.keys(body as object).sort()).toEqual([
      "status",
      "time"
    ]);
  });

  it("returns a valid ISO timestamp", async () => {
    const response = GET();

    const body = await response.json() as {
      status: string;
      time: string;
    };

    expect(Number.isNaN(Date.parse(body.time))).toBe(false);

    expect(new Date(body.time).toISOString()).toBe(
      body.time
    );
  });

  it("returns Cache-Control no-store", () => {
    const response = GET();

    expect(
      response.headers.get("Cache-Control")
    ).toContain("no-store");
  });
});