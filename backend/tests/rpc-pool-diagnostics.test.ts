import { describe, expect, it } from "vitest";
import { describeEndpoints } from "../src/services/rpc-pool.js";

/**
 * Behaviour and module under test: the endpoint list that the RPC pool puts
 * in its "no endpoints available" error (`describeEndpoints` in
 * `backend/src/services/rpc-pool.ts`). Provider keys live in the path or
 * query of an RPC URL, and error text travels into logs and error reports.
 *
 * Existing tests for it: none; `backend/tests` has no rpc-pool test.
 *
 * Instruction (verbatim): "TELL IS MY PROJECT 100% STARTUP READY OR NOT AND
 * WHAT FURTHER IMPLEMENTATIONS DOES IT NEED and then implement everything and
 * then stop".
 */
describe("rpc endpoint diagnostics", () => {
  it("names endpoints by host only, never by path, query or credentials", () => {
    const described = describeEndpoints([
      "https://eth.example.com/v2/PATHKEYVALUE",
      "https://user:USERINFO@rpc.example.org:8545/rpc?apikey=QUERYKEYVALUE",
      "not a url",
    ]);

    expect(described).toBe("eth.example.com, rpc.example.org:8545, invalid-url");
    for (const secret of ["PATHKEYVALUE", "QUERYKEYVALUE", "USERINFO"]) {
      expect(described).not.toContain(secret);
    }
  });
});
