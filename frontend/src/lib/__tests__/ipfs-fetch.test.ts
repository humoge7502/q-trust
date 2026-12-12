/**
 * F4 (2026-12-12): fetchIpfsJson must resolve-and-pin public addresses,
 * time out, and cap body size — a literal-host string check is not an
 * SSRF guard when metadata_uri is attacker-controlled on-chain data.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { fetchIpfsJson, isPrivateIp } from "../ipfs-fetch";

describe("isPrivateIp (mirrors backend webhook ranges)", () => {
  it.each([
    ["127.0.0.1", true],
    ["10.1.2.3", true],
    ["172.20.0.1", true],
    ["192.168.1.1", true],
    ["169.254.169.254", true],
    ["100.64.0.1", true],
    ["0.0.0.0", true],
    ["8.8.8.8", false],
    ["1.1.1.1", false],
    ["93.184.216.34", false],
    ["::1", true],
    ["fd00::1", true],
    ["fe80::1", true],
    ["::ffff:127.0.0.1", true],
    ["::ffff:808:808", false], // ::ffff:8.8.8.8
    ["not-an-ip", true], // unparseable fails closed
    // Audit G-5: expanded-hextet spellings the old string-prefix check missed.
    ["0:0:0:0:0:0:0:1", true], // ::1 loopback, uncompressed
    ["0:0:0:0:0:0:0:0", true], // :: unspecified, uncompressed
    ["64:ff9b::7f00:1", true], // NAT64 embedding 127.0.0.1
    ["64:ff9b::808:808", false], // NAT64 embedding 8.8.8.8
    ["::ffff:7f00:1", true], // mapped hex form of 127.0.0.1
    ["2001:4860:4860::8888", false], // public IPv6 (Google DNS)
    ["2606:4700:4700::1111", false], // public IPv6 (Cloudflare DNS)
    ["100::1", true], // discard prefix
    ["2001:db8::1", true], // documentation prefix
    ["ff02::1", true], // multicast
  ])("%s -> %s", (ip, expected) => {
    expect(isPrivateIp(ip)).toBe(expected);
  });
});

describe("fetchIpfsJson input gates", () => {
  it("rejects loopback/metadata URL literals without fetching", async () => {
    await expect(fetchIpfsJson("https://127.0.0.1/latest/meta-data/")).resolves.toBeNull();
    await expect(fetchIpfsJson("https://169.254.169.254/latest/meta-data/")).resolves.toBeNull();
    await expect(fetchIpfsJson("https://[::1]/x.json")).resolves.toBeNull();
    await expect(fetchIpfsJson("https://localhost/admin")).resolves.toBeNull();
  });

  it("rejects non-HTTPS and credentialed URLs", async () => {
    await expect(fetchIpfsJson("http://example.com/x.json")).resolves.toBeNull();
    await expect(fetchIpfsJson("https://user:pass@example.com/x.json")).resolves.toBeNull();
  });

  it("rejects non-default ports (audit G-5 port-scan oracle)", async () => {
    await expect(fetchIpfsJson("https://example.com:22/x.json")).resolves.toBeNull();
    await expect(fetchIpfsJson("https://example.com:2375/x.json")).resolves.toBeNull();
    await expect(fetchIpfsJson("https://example.com:8443/x.json")).resolves.toBeNull();
  });

  it("rejects malformed CIDs", async () => {
    await expect(fetchIpfsJson("../../etc/passwd")).resolves.toBeNull();
    await expect(fetchIpfsJson("QmShort")).resolves.toBeNull();
  });
});
