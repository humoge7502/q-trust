import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Encryption-at-rest helper for sensitive values stored in Redis
 * (webhook signing secrets). AES-256-GCM with a key from
 * QTRUST_WEBHOOK_ENC_KEY (64 hex chars = 32 bytes).
 *
 * Ciphertext formats:
 *  - "enc.v1.<iv-b64url>.<tag-b64url>.<ct-b64url>": legacy, no AAD.
 *  - "enc.v2.<iv>.<tag>.<ct>": AAD supplied by unscoped callers.
 *  - "enc.v3.<iv>.<tag>.<ct>": tenant+immutable-record-bound AAD. New webhook
 *    subscription/outbox secrets use this format.
 *
 * v3 ciphertexts are rejected by the legacy decrypt helpers, and new records
 * reject v1/v2 ciphertexts. v1/v2 remain readable only through the explicit
 * migration helpers so existing secrets are not silently lost or downgraded.
 *
 * If QTRUST_WEBHOOK_ENC_KEY is not configured, values pass through
 * unencrypted so existing deployments keep working; a one-time
 * warning is logged via onPlaintextFallback.
 */

const KEY_ENV_VAR = "QTRUST_WEBHOOK_ENC_KEY";
const PREFIX = "enc.v1";
const PREFIX_V2 = "enc.v2";
const PREFIX_V3 = "enc.v3";
let warnedNoKey = false;

export function getEncryptionKey(): Buffer | null {
  const raw = process.env[KEY_ENV_VAR];
  if (!raw) return null;
  const key = /^[0-9a-fA-F]{64}$/.test(raw)
    ? Buffer.from(raw, "hex")
    : Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error(
      `${KEY_ENV_VAR} must be 32 bytes (64 hex chars or base64) — got ${key.length}`
    );
  }
  return key;
}

export function encryptionConfigured(): boolean {
  return getEncryptionKey() !== null;
}

function encryptWithPrefix(
  plaintext: string,
  onPlaintextFallback?: () => void,
  aad?: string,
  prefix = PREFIX,
): string {
  if (!plaintext) return "";
  const key = getEncryptionKey();
  if (!key) {
    // Audit H-5: fail-closed in production. Never silently downgrade to
    // plaintext-at-rest for HMAC signing secrets — any read access to Redis
    // would let an attacker forge x-webhook-signature headers and impersonate
    // this service to every subscriber.
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        `${KEY_ENV_VAR} is not set — refusing to store webhook secrets unencrypted in production`
      );
    }
    if (!warnedNoKey) {
      warnedNoKey = true;
      onPlaintextFallback?.();
    }
    return plaintext; // dev-only fallback
  }
  const iv = randomBytes(12);
  // Explicit 128-bit auth tag length (semgrep gcm-no-tag-length): the tag is
  // stored alongside the ciphertext, so its length must be fixed and known.
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  if (aad !== undefined) cipher.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const enc = (b: Buffer) => b.toString("base64url");
  return `${prefix}.${enc(iv)}.${enc(tag)}.${enc(ct)}`;
}

export function encryptSecret(
  plaintext: string,
  onPlaintextFallback?: () => void,
  aad?: string
): string {
  return encryptWithPrefix(
    plaintext,
    onPlaintextFallback,
    aad,
    aad !== undefined ? PREFIX_V2 : PREFIX,
  );
}

/**
 * New webhook secrets must be bound to their tenant and immutable record
 * identity. v3 makes that contract distinguishable from the older v2 AAD
 * envelopes, so a new record never falls back to a legacy decrypt path.
 */
export function encryptIdentityBoundSecret(
  plaintext: string,
  binding: string,
  onPlaintextFallback?: () => void,
): string {
  if (!binding) throw new Error("Cannot encrypt webhook secret: identity binding is required");
  return encryptWithPrefix(plaintext, onPlaintextFallback, binding, PREFIX_V3);
}

export function decryptSecret(stored: string, aad?: string): string {
  if (!stored) return "";
  const parts = stored.split(".");
  if (
    parts.length !== 5 ||
    parts[0] !== "enc" ||
    (parts[1] !== "v1" && parts[1] !== "v2" && parts[1] !== "v3")
  ) {
    // Legacy plaintext record (or empty) — return as-is.
    return stored;
  }
  const key = getEncryptionKey();
  if (!key) {
    throw new Error(`Cannot decrypt webhook secret: ${KEY_ENV_VAR} not configured`);
  }
  const [, , ivB64, tagB64, ctB64] = parts;
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"), {
    authTagLength: 16,
  });
  if (parts[1] === "v2" || parts[1] === "v3") {
    if (typeof aad !== "string" || aad.length === 0) {
      throw new Error(`Cannot decrypt webhook secret: AAD context is required for enc.${parts[1]}`);
    }
    decipher.setAAD(Buffer.from(aad, "utf8"));
  }
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  const pt = Buffer.concat([
    decipher.update(Buffer.from(ctB64, "base64url")),
    decipher.final(),
  ]);
  return pt.toString("utf8");
}

export function isIdentityBoundSecret(stored: string): boolean {
  return stored.startsWith(`${PREFIX_V3}.`);
}

/**
 * Decrypt a ciphertext that MUST carry an identity binding. This is used for
 * new subscription/outbox records: relocating a v1/v2 ciphertext into one of
 * those records cannot downgrade it to the legacy decrypt path.
 */
export function decryptIdentityBoundSecret(stored: string, binding: string): string {
  if (!stored) return "";
  if (!binding) throw new Error("Cannot decrypt webhook secret: identity binding is required");
  if (isIdentityBoundSecret(stored)) return decryptSecret(stored, binding);
  // Outside production an unconfigured key intentionally uses the documented
  // dev-only plaintext fallback. It is never accepted when a key is configured.
  if (!stored.startsWith("enc.") && !encryptionConfigured()) return stored;
  throw new Error("Cannot decrypt webhook secret: identity-bound enc.v3 ciphertext required");
}

/**
 * Explicit migration-only decrypt path for records written before identity
 * binding existed. v1 had no AAD; v2 used a caller-specific AAD (for webhook
 * subscriptions that was address|url, and for the outbox webhook-outbox:url).
 * v3 is deliberately rejected here so callers cannot mix the two trust paths.
 */
export function decryptLegacySecret(stored: string, legacyAad?: string): string {
  if (!stored) return "";
  if (isIdentityBoundSecret(stored)) {
    throw new Error("Cannot use legacy decrypt path for identity-bound enc.v3 ciphertext");
  }
  if (stored.startsWith(`${PREFIX_V2}.`)) {
    if (!legacyAad) throw new Error("Cannot decrypt legacy enc.v2 secret: legacy AAD is required");
    return decryptSecret(stored, legacyAad);
  }
  if (stored.startsWith(`${PREFIX}.`)) return decryptSecret(stored);
  if (stored.startsWith("enc.")) {
    throw new Error("Cannot decrypt webhook secret: unsupported ciphertext format");
  }
  return stored;
}
