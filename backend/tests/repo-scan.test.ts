import { describe, expect, it, afterAll, vi } from "vitest";
import { gzipSync } from "node:zlib";

/**
 * QT-92: a tiny but real gzipped tar archive. The success-path scans now
 * compute the evidence digest from the extracted tree, so the mocked
 * download must be a parseable tar.gz rather than arbitrary bytes.
 */
function tinyTarGz(content = "hello"): Buffer {
  const data = Buffer.from(content, "utf8");
  const header = Buffer.alloc(512);
  header.write("repo-sha/hello.txt", 0, 100, "utf8");
  header.write("000644 \0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(data.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.write("        ", 148, 8, "ascii");
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += header[i]!;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  const pad = (512 - (data.length % 512)) % 512;
  return gzipSync(Buffer.concat([header, data, Buffer.alloc(pad), Buffer.alloc(1024)]));
}

/**
 * Public-repository ingestion (`POST /v1/scan/repo`).
 *
 * The route is the only place the backend fetches a caller-influenced URL, so
 * these tests pin the SSRF guards (slug validation, codeload-only redirects,
 * streaming size cap), the hosted-scanner handoff, and honest error mapping.
 * Network is stubbed; the real scanner is covered by scanner-service/tests.
 */

const API_KEY = "repo-scan-test-key-4b1c9e";
process.env.QTRUST_API_KEYS = API_KEY;
process.env.QTRUST_SCANNER_SERVICE_URL = "https://scanner.example/";
process.env.QTRUST_SCANNER_API_KEY = "scanner-service-key";
process.env.QTRUST_DATA_DIR = process.env.TEMP || "/tmp";

const { parseGithubRepo, normalizeGithubRef, RepoScanError, clearGithubCommitResolveCacheForTests } =
  await import("../src/services/repo-scan.js");
const { registerScannerRoutes } = await import("../src/routes/scanner.js");

async function scannerApp() {
  const { default: Fastify } = await import("fastify");
  const app = Fastify({ logger: false });
  await app.register(registerScannerRoutes);
  return app;
}

type FetchCall = { url: string; init?: RequestInit };
const fetchCalls: FetchCall[] = [];

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  fetchCalls.length = 0;
  // QT-12: commit-resolution cache must not leak between tests.
  clearGithubCommitResolveCacheForTests();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      fetchCalls.push({ url, init });
      return handler(url, init);
    }),
  );
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterAll(() => {
  vi.unstubAllGlobals();
  delete process.env.QTRUST_API_KEYS;
  delete process.env.QTRUST_SCANNER_SERVICE_URL;
  delete process.env.QTRUST_SCANNER_API_KEY;
  delete process.env.QTRUST_DATA_DIR;
});

describe("github repo parsing", () => {
  it("accepts owner/name and github.com URL forms", () => {
    expect(parseGithubRepo("octocat/Spoon-Knife")).toEqual({
      owner: "octocat",
      repo: "Spoon-Knife",
    });
    expect(parseGithubRepo("https://github.com/octocat/Spoon-Knife")).toEqual({
      owner: "octocat",
      repo: "Spoon-Knife",
    });
    expect(parseGithubRepo("https://github.com/octocat/Spoon-Knife.git")).toEqual({
      owner: "octocat",
      repo: "Spoon-Knife",
    });
    expect(parseGithubRepo("github.com/octocat/Spoon-Knife")).toEqual({
      owner: "octocat",
      repo: "Spoon-Knife",
    });
  });

  it("rejects other hosts, extra segments, and traversal", () => {
    for (const bad of [
      "https://evil.example/octocat/Spoon-Knife",
      "https://github.com/octocat/Spoon-Knife/tree/main",
      "octocat",
      "a/b/c",
      "octocat/..",
      "-bad/repo",
      "own er/repo",
    ]) {
      expect(() => parseGithubRepo(bad), bad).toThrow(RepoScanError);
    }
  });

  it("accepts branch refs and rejects traversal/flag refs", () => {
    expect(normalizeGithubRef(undefined)).toBeUndefined();
    expect(normalizeGithubRef("main")).toBe("main");
    expect(normalizeGithubRef("refs/heads/release/1.2")).toBe("refs/heads/release/1.2");
    for (const bad of ["../main", "main/..", "-force", "a//b", "x".repeat(201)]) {
      expect(() => normalizeGithubRef(bad), bad).toThrow(RepoScanError);
    }
  });
});

describe("POST /v1/scan/repo", () => {
  it("requires an API key", async () => {
    stubFetch(() => jsonResponse(500, { error: "should not be called" }));
    const app = await scannerApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/scan/repo",
      payload: { repo: "octocat/Spoon-Knife" },
    });
    expect(res.statusCode).toBe(401);
    expect(fetchCalls).toHaveLength(0);
    await app.close();
  });

  it("rejects an invalid repo before any network call", async () => {
    stubFetch(() => jsonResponse(500, { error: "should not be called" }));
    const app = await scannerApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/scan/repo",
      headers: { "x-api-key": API_KEY },
      payload: { repo: "https://evil.example/a/b" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("owner/name");
    expect(fetchCalls).toHaveLength(0);
    await app.close();
  });

  it("fetches the tarball, forwards it to the scanner service, and returns findings", async () => {
    const archive = tinyTarGz("fake-tarball-contents");
    const resolvedSha = "a".repeat(40);
    stubFetch((url) => {
      if (url.startsWith("https://api.github.com/repos/octocat/Spoon-Knife/commits/")) {
        return jsonResponse(200, { sha: resolvedSha });
      }
      if (url === `https://codeload.github.com/octocat/Spoon-Knife/tar.gz/${resolvedSha}`) {
        return new Response(new Uint8Array(archive), { status: 200 });
      }
      if (url === "https://scanner.example/api/scan") {
        return jsonResponse(200, {
          findings: [
            { asset_type: "source_crypto_usage", host: "app.py", algorithm: "RSA-2048" },
          ],
          files_scanned: 4,
          detector: { python: "stdlib-ast" },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    const app = await scannerApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/scan/repo",
      headers: { "x-api-key": API_KEY },
      payload: { repo: "https://github.com/octocat/Spoon-Knife.git" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.repo).toBe("octocat/Spoon-Knife");
    expect(body.scanType).toBe("full");
    expect(body.filesScanned).toBe(4);
    expect(body.findings).toHaveLength(1);
    expect(body.detector).toEqual({ python: "stdlib-ast" });
    expect(typeof body.timestamp).toBe("string");
    // R-1: immutable commit binding — resolution happened, tarball fetched
    // by SHA, and the bound manifest is present + self-consistent.
    expect(body.commitSha).toBe(resolvedSha);
    expect(body.manifest.commit_sha).toBe(resolvedSha);
    expect(body.manifest.repository).toBe("octocat/Spoon-Knife");
    expect(body.manifest.assessment_id).toMatch(/^[0-9a-f]{64}$/);
    expect(body.manifest.findings_count).toBe(1);
    // QT-92: the evidence digest is the canonical extracted-tree digest, not
    // SHA-256 of the archive bytes (mtime/uid metadata would change that).
    const { computeRepoTreeDigest } = await import("../src/services/repo-tree-digest.js");
    expect(body.manifest.evidence_digest).toBe(await computeRepoTreeDigest(archive));
    expect(body.manifest.evidence_digest).not.toBe(
      (await import("node:crypto")).createHash("sha256").update(archive).digest("hex"),
    );
    const resolveCall = fetchCalls[0];
    expect(resolveCall.url).toContain("api.github.com/repos/octocat/Spoon-Knife/commits/");

    const scannerCall = fetchCalls.find((call) => call.url === "https://scanner.example/api/scan");
    expect(scannerCall?.init?.method).toBe("POST");
    expect(new Headers(scannerCall?.init?.headers).get("x-api-key")).toBe("scanner-service-key");
    const sent = JSON.parse(String(scannerCall?.init?.body)) as {
      archive_b64: string;
      archive_format: string;
      scan_type: string;
    };
    expect(sent.scan_type).toBe("full");
    expect(sent.archive_format).toBe("tar.gz");
    expect(Buffer.from(sent.archive_b64, "base64").equals(archive)).toBe(true);
    await app.close();
  });

  it("passes an explicit ref and scan type through", async () => {
    const resolvedSha = "b".repeat(40);
    stubFetch((url) => {
      if (url.startsWith("https://api.github.com/repos/octocat/Spoon-Knife/commits/refs/heads/release/1.2")) {
        return jsonResponse(200, { sha: resolvedSha });
      }
      if (url === `https://codeload.github.com/octocat/Spoon-Knife/tar.gz/${resolvedSha}`) {
        return new Response(new Uint8Array(tinyTarGz("x")), { status: 200 });
      }
      if (url === "https://scanner.example/api/scan") {
        return jsonResponse(200, { findings: [], files_scanned: 1 });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    const app = await scannerApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/scan/repo",
      headers: { "x-api-key": API_KEY },
      payload: {
        repo: "octocat/Spoon-Knife",
        ref: "refs/heads/release/1.2",
        scanType: "manifests",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().ref).toBe("refs/heads/release/1.2");
    expect(res.json().scanType).toBe("manifests");
    const scannerCall = fetchCalls.find((call) => call.url.endsWith("/api/scan"));
    expect(JSON.parse(String(scannerCall?.init?.body)).scan_type).toBe("manifests");
    await app.close();
  });

  it("maps a missing repository to 404", async () => {
    stubFetch(() => new Response(null, { status: 404 }));
    const app = await scannerApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/scan/repo",
      headers: { "x-api-key": API_KEY },
      payload: { repo: "octocat/does-not-exist" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toContain("not found");
    await app.close();
  });

  it("fails closed when the ref cannot be resolved to a commit (R-1)", async () => {
    stubFetch((url) => {
      if (url.startsWith("https://api.github.com/")) {
        return new Response(null, { status: 404 });
      }
      throw new Error(`tarball must not be fetched for unresolved refs: ${url}`);
    });
    const app = await scannerApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/scan/repo",
      headers: { "x-api-key": API_KEY },
      payload: { repo: "octocat/Spoon-Knife", ref: "no-such-branch" },
    });
    expect(res.statusCode).toBe(404);
    expect(fetchCalls.some((c) => new URL(c.url).hostname === "codeload.github.com")).toBe(false);
    await app.close();
  });

  it("refuses redirects off codeload.github.com", async () => {
    const resolvedSha = "c".repeat(40);
    stubFetch((url) => {
      if (url.startsWith("https://api.github.com/")) {
        return jsonResponse(200, { sha: resolvedSha });
      }
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.example/archive.tar.gz" },
      });
    });
    const app = await scannerApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/scan/repo",
      headers: { "x-api-key": API_KEY },
      payload: { repo: "octocat/Spoon-Knife" },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toContain("redirected off GitHub");
    // R-1: resolution (1) + refused tarball fetch (1); no further hops.
    expect(fetchCalls).toHaveLength(2);
    await app.close();
  });

  it("refuses a redirect that downgrades codeload from https to http", async () => {
    const resolvedSha = "e".repeat(40);
    stubFetch((url) => {
      if (url.startsWith("https://api.github.com/")) {
        return jsonResponse(200, { sha: resolvedSha });
      }
      return new Response(null, {
        status: 302,
        headers: { location: "http://codeload.github.com/octocat/Spoon-Knife/tar.gz/evil" },
      });
    });
    const app = await scannerApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/scan/repo",
      headers: { "x-api-key": API_KEY },
      payload: { repo: "octocat/Spoon-Knife" },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toContain("redirected off GitHub");
    expect(fetchCalls).toHaveLength(2);
    await app.close();
  });

  it("rejects an archive whose declared size exceeds the cap", async () => {
    const resolvedSha = "d".repeat(40);
    stubFetch((url) => {
      if (url.startsWith("https://api.github.com/")) {
        return jsonResponse(200, { sha: resolvedSha });
      }
      return new Response(null, {
        status: 200,
        headers: { "content-length": String(6 * 1024 * 1024) },
      });
    });
    const app = await scannerApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/scan/repo",
      headers: { "x-api-key": API_KEY },
      payload: { repo: "octocat/Spoon-Knife" },
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().error).toContain("larger than 3 MB");
    await app.close();
  });

  it("surfaces a scanner 422 detail and maps scanner failures to 503", async () => {
    const archive = Buffer.from("bytes");
    const resolvedSha = "e".repeat(40);
    stubFetch((url) => {
      if (url.startsWith("https://api.github.com/")) {
        return jsonResponse(200, { sha: resolvedSha });
      }
      if (url.startsWith("https://codeload.github.com/")) {
        return new Response(new Uint8Array(archive), { status: 200 });
      }
      return jsonResponse(422, { detail: "archive contains a file larger than the per-file cap" });
    });
    const app = await scannerApp();
    const rejected = await app.inject({
      method: "POST",
      url: "/v1/scan/repo",
      headers: { "x-api-key": API_KEY },
      payload: { repo: "octocat/Spoon-Knife" },
    });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json().error).toContain("per-file cap");
    await app.close();

    stubFetch((url) => {
      if (url.startsWith("https://api.github.com/")) {
        return jsonResponse(200, { sha: resolvedSha });
      }
      if (url.startsWith("https://codeload.github.com/")) {
        return new Response(new Uint8Array(archive), { status: 200 });
      }
      return jsonResponse(500, { error: "scan failed" });
    });
    const app2 = await scannerApp();
    const failed = await app2.inject({
      method: "POST",
      url: "/v1/scan/repo",
      headers: { "x-api-key": API_KEY },
      payload: { repo: "octocat/Spoon-Knife" },
    });
    expect(failed.statusCode).toBe(503);
    expect(failed.json().error).toBe("hosted scanner service failed");
    await app2.close();
  });

  it.each([
    ["HTTPS to HTTP downgrade", "http://scanner.example/api/scan"],
    ["cross-origin HTTPS redirect", "https://evil.example/api/scan"],
  ])("refuses a hosted-scanner %s without forwarding the archive", async (_kind, location) => {
    const archive = Buffer.from("bytes");
    const resolvedSha = "f".repeat(40);
    stubFetch((url) => {
      if (url.startsWith("https://api.github.com/")) {
        return jsonResponse(200, { sha: resolvedSha });
      }
      if (url.startsWith("https://codeload.github.com/")) {
        return new Response(new Uint8Array(archive), { status: 200 });
      }
      if (url === "https://scanner.example/api/scan") {
        return new Response(null, { status: 307, headers: { location } });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    const app = await scannerApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/scan/repo",
      headers: { "x-api-key": API_KEY },
      payload: { repo: "octocat/Spoon-Knife" },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe("hosted scanner service redirected the scan request");
    const scannerCalls = fetchCalls.filter((call) => call.url.endsWith("/api/scan"));
    expect(scannerCalls).toHaveLength(1);
    expect(scannerCalls[0]?.init?.redirect).toBe("manual");
    await app.close();
  });
});
