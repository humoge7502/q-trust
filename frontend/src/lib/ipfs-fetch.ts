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

/** Expand an IPv6 address to eight zero-padded hextets, or null if unparseable. */
function expandIpv6(address: string): string[] | null {
  const lower = address.toLowerCase().split("%")[0]; // strip zone id
  const halves = lower.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 ? (halves[1] ? halves[1].split(":") : []) : [];
  // Embedded IPv4 in the final group, e.g. ::ffff:127.0.0.1
  const last = tail.length ? tail : head;
  if (last.length && last[last.length - 1].includes(".")) {
    const v4 = last[last.length - 1];
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) return null;
    const [a, b, c, d] = v4.split(".").map(Number);
    if ([a, b, c, d].some((n) => n > 255)) return null;
    last[last.length - 1] = ((a << 8) | b).toString(16);
    last.push(((c << 8) | d).toString(16));
  }
  const missing = 8 - (head.length + tail.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const groups = [...head, ...Array(Math.max(missing, 0)).fill("0"), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => g.padStart(4, "0"));
}

/**
 * True when `address` is private/reserved/unparseable (fail-closed).
 *
 * IPv6 is matched on EXPANDED hextets, not raw string prefixes: `::1` as a
 * string prefix misses the un-compressed spelling `0:0:0:0:0:0:0:1`, and a
 * mapped-v4 spelling like `::ffff:127.0.0.1` must be judged by its embedded
 * IPv4 (audit G-5). Blocked: unspecified/loopback, unique-local fc00::/7,
 * link-local fe80::/10, documentation 2001:db8::/32, NAT64 well-known
 * 64:ff9b::/96 (embeds an IPv4 that bypasses the v4 checks), discard
 * 100::/64, site-local fec0::/10, multicast ff00::/8.
 */
export function isPrivateIp(address: string): boolean {
  if (address.includes(":")) {
    const groups = expandIpv6(address);
    if (!groups) return true;
    const g = groups.map((x) => Number.parseInt(x, 16));
    // ::ffff:a.b.c.d — judge by the embedded IPv4.
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
      return isPrivateIp(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
    }
    if (g.every((x) => x === 0)) return true; // :: unspecified
    if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1 loopback
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
    if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (g[0] === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return true; // 100::/64 discard
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32 documentation
    // 64:ff9b::/96 NAT64 well-known prefix: embedded v4 in the low 32 bits.
    if (g[0] === 0x0064 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
      return isPrivateIp(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
    }
    return false;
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
        // Audit G-5: pin the port to 443. Honoring an attacker-chosen port
        // would turn this into a port-scan oracle against public hosts
        // (e.g. https://victim:22/, :2375/). HTTPS metadata gateways ×
        // always live on 443; a non-default port is rejected below anyway.
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: { host: url.hostname, accept: "application/json" },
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
      // Audit G-5: only the default HTTPS port. A custom port (22, 2375…)
      // on an attacker-named host is a port-scan oracle; redirects are
      // never followed either (https.request does not follow them, and a
      // 3xx here simply yields null — safe and intentional).
      if (parsed.port && parsed.port !== "443") return null;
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
