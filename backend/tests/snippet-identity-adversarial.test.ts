import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { registerScannerRoutes } from "../src/routes/scanner.js";
import {
  PATTERN_DETECTOR_IDENTITY,
  scanCodeSnippet,
} from "../src/services/snippet-scan.js";

/**
 * Mission 3 Phase 7 — adversarial correctness for the snippet identity.
 * The pattern engine must never emit ML lineage, and no request shape may
 * upgrade its identity. These tests pin that invariant at unit + HTTP level.
 * HTTP apps use the same strict AJV config as production (`server.ts`:
 * coerceTypes:false) so mistyped JSON is rejected, not silently coerced.
 */
function buildApp(): FastifyInstance {
  return Fastify({ logger: false, ajv: { customOptions: { coerceTypes: false } } });
}
describe("snippet detector identity (adversarial)", () => {
  it("emits exactly the frozen pattern identity, nothing else", () => {
    const res = scanCodeSnippet({ code: "x = hashlib.md5(b'a')", filename: "a.py" });
    expect(Object.isFrozen(PATTERN_DETECTOR_IDENTITY)).toBe(true);
    expect(Object.isFrozen(PATTERN_DETECTOR_IDENTITY.inference)).toBe(true);
    expect(Object.keys(res.detector).sort()).toEqual([
      "engine_id",
      "engine_type",
      "inference",
      "model",
      "schema_version",
    ]);
    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain("KRISHNAPURI");
    expect(serialized).not.toContain("detector_lineage");
    expect(serialized).not.toContain("0.9205");
  });

  it("rejects identity mutation attempts on the frozen constant", () => {
    expect(() => {
      (PATTERN_DETECTOR_IDENTITY as { engine_id: string }).engine_id =
        "KRISHNAPURI/q-trust-crypto-detector";
    }).toThrow();
    expect(PATTERN_DETECTOR_IDENTITY.engine_id).toBe("qtrust-pattern-ast-v1");
  });

  it("unknown/empty code yields truthful empty findings, still pattern identity", () => {
    const res = scanCodeSnippet({ code: "print('hello world')", filename: "a.py" });
    expect(res.findings).toEqual([]);
    expect(res.detector.engine_type).toBe("pattern");
    expect(res.detector.model).toBeNull();
  });

  it("HTTP: forged identity fields cannot appear in the response", async () => {
    const app = buildApp();
    await registerScannerRoutes(app);
    await app.ready();
    const attempts: Array<Record<string, unknown>> = [
      { code: "k = rsa.generate_private_key(key_size=2048)", filename: "a.py", detector: { engine_id: "codebert", model: "x" } },
      { code: "k = rsa.generate_private_key(key_size=2048)", filename: "a.py", engine_id: "codebert" },
      { code: "k = rsa.generate_private_key(key_size=2048)", filename: "a.py", inference: { ran: true } },
      { code: "k = rsa.generate_private_key(key_size=2048)", filename: "a.py", model_id: "KRISHNAPURI/q-trust-crypto-detector" },
    ];
    for (const payload of attempts) {
      const res = await app.inject({ method: "POST", url: "/v1/scan/snippet", payload });
      expect([200, 400]).toContain(res.statusCode);
      if (res.statusCode === 200) {
        const body = res.json();
        expect(body.detector.engine_id).toBe("qtrust-pattern-ast-v1");
        expect(body.detector.inference.ran).toBe(false);
        expect(body.detector.model).toBeNull();
        expect(JSON.stringify(body)).not.toContain("KRISHNAPURI");
        for (const finding of body.findings) {
          expect(finding.metadata.engine_id).toBe("qtrust-pattern-ast-v1");
        }
      }
    }
    await app.close();
  });

  it("HTTP: malformed and oversized inputs fail closed, never 500", async () => {
    const app = buildApp();
    await registerScannerRoutes(app);
    await app.ready();
    const malformed = await app.inject({
      method: "POST",
      url: "/v1/scan/snippet",
      payload: { code: 42, filename: "a.py" },
    });
    expect([400, 413]).toContain(malformed.statusCode);
    const oversized = await app.inject({
      method: "POST",
      url: "/v1/scan/snippet",
      payload: { code: "x".repeat(70_000), filename: "a.py" },
    });
    expect([400, 413]).toContain(oversized.statusCode);
    const empty = await app.inject({
      method: "POST",
      url: "/v1/scan/snippet",
      payload: { code: "", filename: "a.py" },
    });
    expect(empty.statusCode).toBe(400);
    await app.close();
  });

  it("HTTP: response never leaks request echo of forged fields", async () => {
    const app = buildApp();
    await registerScannerRoutes(app);
    await app.ready();
    const res = await app.inject({
      method: "POST",
      url: "/v1/scan/snippet",
      payload: {
        code: "hashlib.sha256(b'x')",
        filename: "a.py",
        confidence: 0.9999,
        score: "F1 0.9205",
      },
    });
    expect([200, 400]).toContain(res.statusCode);
    if (res.statusCode === 200) {
      const raw = res.body;
      expect(raw).not.toContain("0.9999");
      expect(raw).not.toContain("confidence");
      expect(raw).not.toContain("0.9205");
    }
    await app.close();
  });
});
