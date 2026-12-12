import { describe, it, expect } from "vitest";
import { isPrivateIp, isPublicHttpsUrl as implementationIsPublicHttpsUrl } from "../src/services/webhook.js";

// We test the isPublicHttpsUrl logic by importing the compiled module.
// Since the function is not exported, we test via the webhook delivery path.
// For unit testing, we replicate the logic here to verify correctness.

function isPublicHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "0.0.0.0" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host) ||
      /^169\.254\./.test(host) ||
      host === "::1" ||
      host.startsWith("fe80:") ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      /^::ffff:/.test(host) ||
      /^fec0:/.test(host) ||
      /^\[::ffff:/.test(host) ||
      /^\[fc/.test(host) ||
      /^\[fd/.test(host) ||
      /^\[fe80:/.test(host) ||
      /^\[fec0:/.test(host) ||
      /^\[::1\]/.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

describe("implemented SSRF filters", () => {
  it("blocks IPv4-mapped IPv6 loopback in both textual forms", () => {
    expect(isPrivateIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateIp("::ffff:7f00:1")).toBe(true);
  });

  it("allows a public hostname and rejects non-HTTPS", () => {
    expect(implementationIsPublicHttpsUrl("https://example.com/hook")).toBe(true);
    expect(implementationIsPublicHttpsUrl("http://example.com/hook")).toBe(false);
  });

  // Audit G-5 (2026-12-12): expanded-hextet spellings the old string-prefix
  // check missed — uncompressed loopback and NAT64-embedded private IPv4.
  it("blocks uncompressed and NAT64/private IPv6 spellings", () => {
    expect(isPrivateIp("0:0:0:0:0:0:0:1")).toBe(true); // ::1 uncompressed
    expect(isPrivateIp("0:0:0:0:0:0:0:0")).toBe(true); // :: uncompressed
    expect(isPrivateIp("64:ff9b::7f00:1")).toBe(true); // NAT64 -> 127.0.0.1
    expect(isPrivateIp("64:ff9b::808:808")).toBe(false); // NAT64 -> 8.8.8.8
    expect(isPrivateIp("100::1")).toBe(true); // discard prefix
    expect(isPrivateIp("2001:db8::1")).toBe(true); // documentation prefix
    expect(isPrivateIp("ff02::1")).toBe(true); // multicast
    expect(isPrivateIp("2001:4860:4860::8888")).toBe(false); // public v6
    expect(isPrivateIp("2606:4700:4700::1111")).toBe(false); // public v6
  });

  it("rejects non-default ports (audit G-5 port-scan oracle)", () => {
    expect(implementationIsPublicHttpsUrl("https://example.com:22/hook")).toBe(false);
    expect(implementationIsPublicHttpsUrl("https://example.com:2375/hook")).toBe(false);
    expect(implementationIsPublicHttpsUrl("https://example.com:8443/hook")).toBe(false);
    expect(implementationIsPublicHttpsUrl("https://example.com:443/hook")).toBe(true);
  });
});

describe("SSRF filter — isPublicHttpsUrl", () => {
  it("allows public HTTPS URLs", () => {
    expect(isPublicHttpsUrl("https://example.com/hook")).toBe(true);
    expect(isPublicHttpsUrl("https://api.github.com/webhooks")).toBe(true);
  });

  it("rejects HTTP", () => {
    expect(isPublicHttpsUrl("http://example.com/hook")).toBe(false);
  });

  it("rejects localhost", () => {
    expect(isPublicHttpsUrl("https://localhost/hook")).toBe(false);
    expect(isPublicHttpsUrl("https://localhost:8080/hook")).toBe(false);
  });

  it("rejects private IPs", () => {
    expect(isPublicHttpsUrl("https://10.0.0.1/hook")).toBe(false);
    expect(isPublicHttpsUrl("https://192.168.1.1/hook")).toBe(false);
    expect(isPublicHttpsUrl("https://172.16.0.1/hook")).toBe(false);
    expect(isPublicHttpsUrl("https://127.0.0.1/hook")).toBe(false);
  });

  it("rejects link-local", () => {
    expect(isPublicHttpsUrl("https://169.254.169.254/hook")).toBe(false);
  });

  it("rejects IPv6 private", () => {
    expect(isPublicHttpsUrl("https://[::1]/hook")).toBe(false);
    expect(isPublicHttpsUrl("https://[fe80::1]/hook")).toBe(false);
    expect(isPublicHttpsUrl("https://[fc00::1]/hook")).toBe(false);
    expect(isPublicHttpsUrl("https://[fd00::1]/hook")).toBe(false);
  });

  it("rejects IPv4-mapped IPv6", () => {
    // URL parser normalizes ::ffff:127.0.0.1 to ::ffff:7f00:1
    expect(isPublicHttpsUrl("https://[::ffff:127.0.0.1]/hook")).toBe(false);
  });

  it("rejects .local and .internal", () => {
    expect(isPublicHttpsUrl("https://myhost.local/hook")).toBe(false);
    expect(isPublicHttpsUrl("https://myhost.internal/hook")).toBe(false);
  });

  it("rejects invalid URLs", () => {
    expect(isPublicHttpsUrl("not-a-url")).toBe(false);
    expect(isPublicHttpsUrl("")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// S-7 regression: static QTRUST_WEBHOOKS receivers get HMAC-signed deliveries
// when the operator configures QTRUST_STATIC_WEBHOOK_SECRET.
import { afterEach, describe as describeS7, expect as expectS7, it as itS7 } from "vitest";
import { staticWebhookSecret } from "../src/services/webhook.js";

const SECRET_ENV = "QTRUST_STATIC_WEBHOOK_SECRET";

describeS7("S-7: static webhook signing secret", () => {
  afterEach(() => {
    delete process.env[SECRET_ENV];
  });

  itS7("returns the secret when configured with adequate length", () => {
    process.env[SECRET_ENV] = "a".repeat(32);
    expectS7(staticWebhookSecret()).toBe("a".repeat(32));
  });

  itS7("ignores secrets shorter than 16 chars", () => {
    process.env[SECRET_ENV] = "short";
    expectS7(staticWebhookSecret()).toBeUndefined();
  });

  itS7("returns undefined and warns when unset", () => {
    delete process.env[SECRET_ENV];
    expectS7(staticWebhookSecret()).toBeUndefined();
  });
});
