/**
 * Public-repository ingestion for `POST /v1/scan/repo`.
 *
 * The only network source this module will talk to is codeload.github.com: the
 * caller supplies an `owner/name` pair (or a github.com URL) which is validated
 * against a strict slug grammar before it is interpolated into a URL, and every
 * redirect is re-checked against the codeload host. The archive is capped while
 * it streams, then forwarded to the hosted scanner service (or scanned by the
 * local Python fallback when running on an operator machine).
 */
import { execFile } from "node:child_process";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { FastifyBaseLogger } from "fastify";
import { SCANNER_SERVICE_API_KEY, SCANNER_SERVICE_URL } from "../config.js";
import { withPythonSlot } from "./python-limiter.js";
import { subprocessEnv } from "./subprocess-env.js";
import {
  buildManifest,
  computeFindingsDigest,
  type AssessmentManifest,
} from "./assessment-manifest.js";
import { computeRepoTreeDigest, RepoArchiveError } from "./repo-tree-digest.js";

const execFileAsync = promisify(execFile);

const ARCHIVE_SCAN_SCRIPT = fileURLToPath(
  new URL("../../scripts/run_archive_scan.py", import.meta.url),
);

export const MAX_REPO_ARCHIVE_BYTES = 3 * 1024 * 1024;
const CODELOAD_HOST = "codeload.github.com";
const GITHUB_API_HOST = "api.github.com";
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 30_000;
const RESOLVE_TIMEOUT_MS = 15_000;
const SCAN_TIMEOUT_MS = 60_000;
const SHA40_RE = /^[0-9a-f]{40}$/;

// QT-12: commit resolution goes through the unauthenticated GitHub API
// (60 req/h per egress IP) unless GITHUB_TOKEN is configured, and repeated
// scans of the same ref re-resolve every time. Authenticate when a token is
// present and cache (owner, repo, ref) -> SHA briefly. A mutable ref cached
// for <=60 s can only name the commit that was HEAD at resolution time; the
// archive is still fetched BY that SHA, so the R-1 invariant (never scan a
// mutable ref) is preserved — the cache only skips a redundant lookup.
const COMMIT_RESOLVE_CACHE_TTL_MS = 60_000;
const COMMIT_RESOLVE_CACHE_MAX = 512;
const commitResolveCache = new Map<string, { sha: string; expiresAt: number }>();

/** Test seam: drop all cached commit resolutions. */
export function clearGithubCommitResolveCacheForTests(): void {
  commitResolveCache.clear();
}

function githubToken(): string | undefined {
  const token = process.env.GITHUB_TOKEN?.trim() || process.env.QTRUST_GITHUB_TOKEN?.trim();
  return token ? token : undefined;
}

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const REF_SEGMENT_RE = /^[A-Za-z0-9._-]{1,100}$/;

export type RepoScanType = "source" | "manifests" | "full";
export type RepoScanStatus = 400 | 404 | 413 | 422 | 502 | 503;

export class RepoScanError extends Error {
  readonly statusCode: RepoScanStatus;

  constructor(message: string, statusCode: RepoScanStatus) {
    super(message);
    this.name = "RepoScanError";
    this.statusCode = statusCode;
  }
}

/**
 * QT-92: validate the configured scanner service URL before use. Prod must
 * use https so archives and findings are never sent in plaintext; local dev
 * may use http (for example a localhost scanner-service).
 */
export function assertScannerServiceUrl(
  raw: string,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new RepoScanError("QTRUST_SCANNER_SERVICE_URL is not a valid URL", 503);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new RepoScanError("QTRUST_SCANNER_SERVICE_URL must use http or https", 503);
  }
  if (nodeEnv === "production" && url.protocol !== "https:") {
    throw new RepoScanError("QTRUST_SCANNER_SERVICE_URL must use https in production", 503);
  }
  return url;
}

/** Parse `owner/name`, `owner/name.git`, or a github.com repository URL. */
export function parseGithubRepo(input: string): { owner: string; repo: string } {
  const text = input.trim();
  const urlMatch = /^https?:\/\/github\.com\/([^/?#]+)\/([^/?#]+)\/?$/i.exec(text);
  const candidate = (urlMatch ? `${urlMatch[1]}/${urlMatch[2]}` : text.replace(/^github\.com\//i, ""))
    .replace(/\.git$/i, "");
  const parts = candidate.split("/");
  if (parts.length !== 2) {
    throw new RepoScanError("repo must be owner/name or a github.com repository URL", 400);
  }
  const [owner, repo] = parts;
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === "." || repo === "..") {
    throw new RepoScanError("repo must be owner/name or a github.com repository URL", 400);
  }
  return { owner, repo };
}

/** Branch, tag, or commit ref; rejects traversal, flags, and control bytes. */
export function normalizeGithubRef(input: string | undefined): string | undefined {
  if (input === undefined) return undefined;
  const ref = input.trim();
  if (!ref || ref.length > 200) throw new RepoScanError("ref is not a valid git ref", 400);
  const segments = ref.split("/");
  if (
    segments.length > 5 ||
    segments.some(
      (segment) =>
        !REF_SEGMENT_RE.test(segment) || segment === "." || segment === ".." || segment.startsWith("-"),
    )
  ) {
    throw new RepoScanError("ref is not a valid git ref", 400);
  }
  return ref;
}

function codeloadUrl(owner: string, repo: string, ref: string | undefined): string {
  const tail = ref
    ? ref.split("/").map(encodeURIComponent).join("/")
    : "HEAD";
  return `https://${CODELOAD_HOST}/${owner}/${repo}/tar.gz/${tail}`;
}

async function readCappedBody(response: Response): Promise<Buffer> {
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > MAX_REPO_ARCHIVE_BYTES) {
      throw new RepoScanError("repository archive is larger than 3 MB", 413);
    }
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_REPO_ARCHIVE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new RepoScanError("repository archive is larger than 3 MB", 413);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

/** Download a public repository tarball, following only codeload redirects. */
export async function fetchRepoArchive(
  owner: string,
  repo: string,
  ref: string | undefined,
): Promise<Buffer> {
  let url = codeloadUrl(owner, repo, ref);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let response: Response;
    try {
      response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { accept: "application/x-gzip", "user-agent": "qtrust-repo-scan/1.0" },
      });
    } catch (err) {
      throw new RepoScanError(
        err instanceof Error && err.name === "TimeoutError"
          ? "timed out downloading the repository archive"
          : "could not reach GitHub",
        502,
      );
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new RepoScanError("GitHub redirect had no location", 502);
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new RepoScanError("GitHub redirect was not a valid URL", 502);
      }
      if (next.protocol !== "https:" || next.hostname !== CODELOAD_HOST) {
        throw new RepoScanError("repository archive redirected off GitHub", 502);
      }
      url = next.toString();
      continue;
    }
    if (response.status === 404) {
      throw new RepoScanError("repository or ref not found", 404);
    }
    if (!response.ok) {
      throw new RepoScanError(`GitHub returned status ${response.status}`, 502);
    }
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > MAX_REPO_ARCHIVE_BYTES) {
      throw new RepoScanError("repository archive is larger than 3 MB", 413);
    }
    return readCappedBody(response);
  }
  throw new RepoScanError("too many redirects fetching the repository archive", 502);
}

function scanFailureFrom(err: unknown): RepoScanError | null {
  const stdout = (err as { stdout?: string }).stdout;
  if (typeof stdout !== "string" || !stdout.trim()) return null;
  try {
    const parsed = JSON.parse(stdout) as { error?: unknown; status?: unknown };
    if (typeof parsed.error !== "string") return null;
    return new RepoScanError(parsed.error, parsed.status === 422 ? 422 : 503);
  } catch {
    return null;
  }
}

async function scanArchiveLocally(payload: object): Promise<Record<string, unknown>> {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "qtrust-repo-scan-"));
  const payloadPath = path.join(tempDir, "payload.json");
  try {
    await fsp.writeFile(payloadPath, JSON.stringify(payload), "utf8");
    const pythonBin = process.env.QTRUST_INSPECTOR_PYTHON || "python3";
    // QT-21: share the global Python worker cap with scans/assurance/GPU.
    const { stdout } = await withPythonSlot(() =>
      execFileAsync(pythonBin, [ARCHIVE_SCAN_SCRIPT, "--payload", payloadPath], {
        timeout: SCAN_TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
        // QT-82: allowlisted child environment and hard kill on timeout.
        killSignal: "SIGKILL",
        env: subprocessEnv(),
      }),
    );
    return JSON.parse(stdout) as Record<string, unknown>;
  } catch (err) {
    throw scanFailureFrom(err) ?? new RepoScanError("local archive scanner unavailable", 503);
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function scanArchive(
  archive: Buffer,
  scanType: RepoScanType,
  log: Pick<FastifyBaseLogger, "warn">,
): Promise<Record<string, unknown>> {
  const payload = {
    archive_b64: archive.toString("base64"),
    archive_format: "tar.gz",
    scan_type: scanType,
  };

  if (SCANNER_SERVICE_URL) {
    assertScannerServiceUrl(SCANNER_SERVICE_URL);
    let response: Response;
    try {
      response = await fetch(`${SCANNER_SERVICE_URL}/api/scan`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/json",
          ...(SCANNER_SERVICE_API_KEY ? { "x-api-key": SCANNER_SERVICE_API_KEY } : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(SCAN_TIMEOUT_MS),
      });
    } catch (err) {
      log.warn({ err }, "Hosted scanner service unreachable");
      throw new RepoScanError("hosted scanner service is unreachable", 503);
    }
    if (response.status >= 300 && response.status < 400) {
      log.warn({ status: response.status }, "Hosted scanner redirected the archive scan");
      throw new RepoScanError("hosted scanner service redirected the scan request", 503);
    }
    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as { detail?: unknown } | null;
      log.warn({ status: response.status }, "Hosted scanner rejected an archive scan");
      throw new RepoScanError(
        response.status === 422 && typeof detail?.detail === "string"
          ? detail.detail
          : "hosted scanner service failed",
        response.status === 422 ? 422 : 503,
      );
    }
    return (await response.json()) as Record<string, unknown>;
  }

  if (process.env.VERCEL || process.env.QTRUST_SERVERLESS === "1") {
    throw new RepoScanError("hosted scanner service is not configured", 503);
  }
  return scanArchiveLocally(payload);
}

/**
 * Resolve a branch/tag/short-SHA ref to its immutable full commit SHA via
 * the pinned GitHub API host (Mission 4 R-1). Fail-closed: an unresolvable
 * ref is an error, never a silent fall-back to ref-string identity — a
 * mutable branch name must never be presented as a commit identity.
 * `options.fetchFn` exists for tests; production uses global fetch.
 */
export async function resolveGithubCommit(
  owner: string,
  repo: string,
  ref: string | undefined,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const wanted = ref ?? "HEAD";
  const cacheKey = `${owner}/${repo}@${wanted}`;
  const cached = commitResolveCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.sha;
  let response: Response;
  try {
    const token = githubToken();
    response = await fetchFn(
      `https://${GITHUB_API_HOST}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${wanted.split("/").map(encodeURIComponent).join("/")}`,
      {
        signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "qtrust-repo-scan/1.0",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      },
    );
  } catch {
    throw new RepoScanError("could not resolve repository ref to a commit", 502);
  }
  if (response.status === 404) {
    throw new RepoScanError("repository or ref not found", 404);
  }
  if (!response.ok) {
    throw new RepoScanError(`GitHub commit resolution returned status ${response.status}`, 502);
  }
  const body = (await response.json().catch(() => null)) as { sha?: unknown } | null;
  if (!body || typeof body.sha !== "string" || !SHA40_RE.test(body.sha)) {
    throw new RepoScanError("GitHub did not return a full commit SHA", 502);
  }
  // A full-SHA ref must resolve to itself; anything else means the API
  // answered for a different object than the caller asked to bind.
  if (SHA40_RE.test(wanted) && body.sha !== wanted) {
    throw new RepoScanError("resolved commit does not match the requested SHA", 502);
  }
  if (commitResolveCache.size >= COMMIT_RESOLVE_CACHE_MAX) {
    const oldest = commitResolveCache.keys().next().value;
    if (oldest !== undefined) commitResolveCache.delete(oldest);
  }
  commitResolveCache.set(cacheKey, { sha: body.sha, expiresAt: Date.now() + COMMIT_RESOLVE_CACHE_TTL_MS });
  return body.sha;
}

export interface RepoScanResult {
  repo: string;
  ref?: string;
  /** Immutable resolved commit the archive was fetched at (R-1). */
  commitSha: string;
  scanType: RepoScanType;
  findings: unknown[];
  filesScanned?: number;
  detector?: Record<string, string>;
  /** Deterministic bound manifest for this assessment (R-1). */
  manifest: AssessmentManifest;
}

export async function scanGithubRepo(options: {
  repo: string;
  ref?: string;
  scanType: RepoScanType;
  log: Pick<FastifyBaseLogger, "warn">;
  /** Test seam for commit resolution; defaults to the GitHub API. */
  resolveCommit?: (owner: string, repo: string, ref: string | undefined) => Promise<string>;
}): Promise<RepoScanResult> {
  const { owner, repo } = parseGithubRepo(options.repo);
  const ref = normalizeGithubRef(options.ref);
  // R-1: resolve FIRST and fail closed — if we cannot name the exact
  // commit, we do not scan (a mutable ref is not an identity).
  const commitSha = await (options.resolveCommit ?? ((o, r, rf) => resolveGithubCommit(o, r, rf)))(owner, repo, ref);
  // Fetch the immutable SHA itself (not the mutable ref) so no branch
  // movement between resolution and download can swap the assessed tree.
  const archive = await fetchRepoArchive(owner, repo, commitSha);
  const result = await scanArchive(archive, options.scanType, options.log);
  let evidenceDigest: string;
  try {
    // QT-92: digest the extracted tree's content, not the archive bytes (gzip
    // and tar metadata would make the same tree hash differently).
    evidenceDigest = await computeRepoTreeDigest(archive);
  } catch (err) {
    if (err instanceof RepoArchiveError) {
      throw new RepoScanError("repository archive could not be parsed", 422);
    }
    throw err;
  }
  const findings = Array.isArray(result.findings) ? result.findings : [];
  const detector =
    result.detector && typeof result.detector === "object"
      ? (result.detector as Record<string, string>)
      : undefined;
  const manifest = buildManifest({
    schema_version: 1,
    repository: `${owner}/${repo}`,
    commit_sha: commitSha,
    ...(ref ? { ref_input: ref } : {}),
    scanner: {
      engine_id: detector?.engine_id ?? "qtrust-inspector",
      engine_type: "ast",
      engine_version: detector?.engine_version ?? "unknown",
      config_hash: null,
      model_id: null,
    },
    assessment_policy: "nist-sp800-131a+cnssa-2.0",
    scan_type: options.scanType,
    findings_count: findings.length,
    findings_digest: computeFindingsDigest(
      findings.map((f) => {
        const row = (f ?? {}) as Record<string, unknown>;
        return {
          algorithm: typeof row.algorithm === "string" ? row.algorithm : undefined,
          severity: typeof row.severity === "string" ? row.severity : undefined,
          file: typeof row.file === "string" ? row.file : undefined,
          line: typeof row.line === "number" ? row.line : undefined,
        };
      }),
    ),
    evidence_digest: evidenceDigest,
    created_at: new Date().toISOString(),
    supersedes: null,
  });
  return {
    repo: `${owner}/${repo}`,
    ...(ref ? { ref } : {}),
    commitSha,
    scanType: options.scanType,
    findings,
    ...(typeof result.files_scanned === "number" ? { filesScanned: result.files_scanned } : {}),
    ...(detector ? { detector } : {}),
    manifest,
  };
}
