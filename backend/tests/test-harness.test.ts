import { describe, expect, it } from "vitest";

describe("QT-317 backend test harness", () => {
  it("pins standalone mode off so no test binds port 3001", () => {
    expect(process.env.QTRUST_STANDALONE).toBe("0");
  });
});
