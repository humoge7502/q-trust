import "server-only";

/**
 * Server-side fetch of verification-page metadata (F4, 2026-12-12).
 *
 * `metadata_uri` is attacker-influenceable on-chain data, and this fetch runs
 * on the server during `/v/[id]` rendering. The previous implementation was
 * guarded only by literal-host string checks (`localhost`, `127.`…) with no
 * DNS validation, no timeout and no size cap: a public hostname rebinding to
 * `169.254.169.254`/RFC1918 would be fetched, a slow endpoint could hang the
 * verification page indefinitely, and a multi-GB JSON body would OOM the
 * render. This module mirrors the backend's proven pattern
 * (`backend/src/services/webhook.ts` `resolvePublicAddress`): resolve ONCE,
 * reject if ANY address is private/reserved, then dial the validated IP
 * directly with the original hostname pinned as Host/SNI — so the connection
 * cannot be re-bound between check and use.
 *
 * Kept out of `lib/api.ts` (imported by browser bundles) so `node:dns` /
 * `node:https` never enter the client graph.
 */
import * as dns from "node:dns";
import * as https from "node:https";

const FETCH_TIMEOUT_MS = 5_000;
const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB of metadata JSON is generous

const CID_V0 = /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/;
const CID_V1 = /^b[a-z2-7]{58,}$/; // base32-encoded CIDv1

/** Bare CIDv0/CIDv1 (optionally `ipfs://`-prefixed) — nothing else is fetched. */
export function isValidIpfsCid(cidOrUri: string): boolean {
  const cid = cidOrUri.replace(/^ipfs:\/\//, "");
  return CID_V0.test(cid) || CID_V1.test(cid);
}

function ipv4ToLong(ip: string): number {
  return ip.split(".").reduce((acc, octet) => (acc * 256 + Number(octet)) >>> 0, 0) >>> 0;
}

function ipv4InCidr(ip: string, cidr: string): boolean {
  const [range, bitsStr] = cidr.split("/");
  const bits = Number(bitsStr);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipv4ToLong(ip) & mask) === (ipv4ToLong(range) & mask);
}

// Same blocked ranges as the backend webhook/DID SSRF guards — keep in sync.
const BLOCKED_IPV4_CIDRS = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
];

const BLOCKED_IPV6_PREFIXES = ["::", "::1", "fc", "fd", "fe8", "fe9", "fea", "feb", "ff", "fec0"];

function mappedIpv4FromIpv6(address: string): string | null {
  const match = address
    .toLowerCase()
    .match(/^::ffff:(?:([0-9a-f]{1,4}):([0-9a-f]{1,4})|(\d{1,3}(?:\.\d{1,3}){3}))$/);
  if (!match) return null;
  if (match[3]) return match[3];
  const high = Number.parseInt(match[1], 16);
  const low = Number.parseInt(match[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

/** True when `address` is private/reserved/unparseable (fail-closed). */
export function isPrivateIp(address: string): boolean {
  if (address.includes(":")) {
    const lower = address.toLowerCase();
    const mapped = mappedIpv4FromIpv6(lower);
    if (mapped) return isPrivateIp(mapped);
    return BLOCKED_IPV6_PREFIXES.some((p) => lower === p || lower.startsWith(p));
  }
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return true;
  return BLOCKED_IPV4_CIDRS.some((cidr) => ipv4InCidr(address, cidr));
}

interface ResolvedHost {
  address: string;
  family: number;
}

/**
 * Resolve once and validate EVERY returned address. Any private/reserved
 * result rejects the fetch (a mixed answer is a rebinding attempt).
 */
export async function resolvePublicAddress(hostname: string): Promise<ResolvedHost> {
  const results = await dns.promises.lookup(hostname, { all: true });
  if (!results.length) throw new Error(`DNS resolution returned no addresses for ${hostname}`);
  for (const { address } of results) {
    if (isPrivateIp(address)) {
      throw new Error(`Hostname ${hostname} resolves to a blocked (private/reserved) address`);
    }
  }
  return results[0];
}

function fetchPinnedJson(url: URL, address: string, family: number): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const req = https.request(
      {
        protocol: "https:",
        hostname: address,
        family,
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: { host: url.host, accept: "application/json" },
        servername: url.hostname, // SNI + certificate validation vs original hostname
        timeout: FETCH_TIMEOUT_MS,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve(null);
          return;
        }
        const declared = Number(res.headers["content-length"] ?? 0);
        if (declared > MAX_BODY_BYTES) {
          res.destroy();
          resolve(null);
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        res.on("data", (chunk: Buffer) => {
          received += chunk.length;
          if (received > MAX_BODY_BYTES) {
            res.destroy();
            resolve(null);
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
            resolve(
              parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
                ? (parsed as Record<string, unknown>)
                : null,
            );
          } catch {
            resolve(null);
          }
        });
        res.on("error", () => resolve(null));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
    req.end();
  });
}

/**
 * Fetch verification metadata JSON for a CID or a public HTTPS URL.
 * Returns null on any failure (bad input, blocked address, timeout,
 * oversize, non-JSON) — the verification page renders without metadata.
 */
export async function fetchIpfsJson(cidOrUri: string): Promise<Record<string, unknown> | null> {
  const gateway = process.env.NEXT_PUBLIC_IPFS_GATEWAY ?? "https://ipfs.io/ipfs/";
  let target: URL;
  if (/^https?:\/\//i.test(cidOrUri)) {
    try {
      const parsed = new URL(cidOrUri);
      if (parsed.protocol !== "https:") return null;
      if (parsed.username || parsed.password) return null;
      target = parsed;
    } catch {
      return null;
    }
  } else {
    const cid = cidOrUri.replace(/^ipfs:\/\//, "");
    if (!isValidIpfsCid(cid)) return null;
    try {
      target = new URL(`${gateway}${cid}`);
    } catch {
      return null;
    }
    if (target.protocol !== "https:") return null;
  }

  const host = target.hostname.toLowerCase();
  // Literal private hosts never reach DNS (also covers IP-literal targets).
  if (isPrivateIp(host) || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    return null;
  }

  let resolved: ResolvedHost;
  try {
    resolved = await resolvePublicAddress(target.hostname);
  } catch {
    return null;
  }
  return fetchPinnedJson(target, resolved.address, resolved.family);
}
