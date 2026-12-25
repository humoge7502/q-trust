import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyWithCodeBert } from "../src/services/ai-migration.js";

const originalFetch = globalThis.fetch;
const originalUrl = process.env.QTRUST_CODEBERT_URL;
const originalKey = process.env.QTRUST_ML_API_KEY;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalUrl === undefined) delete process.env.QTRUST_CODEBERT_URL;
  else process.env.QTRUST_CODEBERT_URL = originalUrl;
  if (originalKey === undefined) delete process.env.QTRUST_ML_API_KEY;
  else process.env.QTRUST_ML_API_KEY = originalKey;
  vi.restoreAllMocks();
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Mirror ml-inference strict-mode auth: 401 on missing/wrong x-api-key. */
function strictMlService(expectedKey: string) {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (headers.get("x-api-key") !== expectedKey) {
      return json(401, { detail: "Invalid or missing ML service API key" });
    }
    return json(200, {
      uses_crypto: true,
      probability: 0.91,
      threshold: 0.5,
      temperature: 1.841566,
      model_id: "KRISHNAPURI/q-trust-crypto-detector",
      model_revision: "0123456789abcdef0123456789abcdef01234567",
      runtime: "onnxruntime",
    });
  });
}

describe("backend -> ml-inference strict x-api-key contract (D-09)", () => {
  it("forwards QTRUST_ML_API_KEY and reports live inference truthfully", async () => {
    process.env.QTRUST_CODEBERT_URL = "http://ml-inference.test/";
    process.env.QTRUST_ML_API_KEY = "strict-service-key";
    const fetchSpy = strictMlService("strict-service-key");
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const result = await classifyWithCodeBert({
      code: 'const sig = crypto.sign("RSA-SHA256", buf, key);',
      language: "typescript",
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://ml-inference.test/predict");
    expect(new Headers(init.headers).get("x-api-key")).toBe("strict-service-key");
    expect(result.detector.inferenceRan).toBe(true);
    expect(result.detector.engine).toBe("codeberta-v4-onnx");
    expect(result.detector.modelId).toBe("KRISHNAPURI/q-trust-crypto-detector");
    expect(result.probability).toBe(0.91);
  });

  it("omits x-api-key when unconfigured and falls back honestly on strict 401", async () => {
    process.env.QTRUST_CODEBERT_URL = "http://ml-inference.test";
    delete process.env.QTRUST_ML_API_KEY;
    const fetchSpy = strictMlService("strict-service-key");
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const result = await classifyWithCodeBert({ code: "x = 1" });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).has("x-api-key")).toBe(false);
    expect(result.detector.inferenceRan).toBe(false);
    expect(result.detector.engine).toBe("deterministic-pattern-fallback");
    expect(result.detector.modelId).toBeNull();
    expect(result.probability).toBeNull();
    expect(result.detector.note).toMatch(/inference service unreachable/i);
  });

  it("never fabricates ML probabilities when the key is wrong (401)", async () => {
    process.env.QTRUST_CODEBERT_URL = "http://ml-inference.test";
    process.env.QTRUST_ML_API_KEY = "wrong-key";
    const fetchSpy = strictMlService("strict-service-key");
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const result = await classifyWithCodeBert({ code: "x = 1" });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get("x-api-key")).toBe("wrong-key");
    expect(result.detector.inferenceRan).toBe(false);
    expect(result.probability).toBeNull();
  });
});
