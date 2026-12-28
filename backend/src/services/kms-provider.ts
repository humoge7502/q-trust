import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ed25519 } from "@noble/curves/ed25519";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  DEV_KMS_MASTER_KEY,
  LOCAL_DEV_ENV,
  isExplicitLocalDevelopment,
} from "./enterprise-config.js";

/**
 * Stage 5 — Enterprise Key Management & Hybrid Post-Quantum Signing Service.
 *
 * Provides:
 *  - Versioned AES-256-GCM envelope encryption (`enc.v2.<keyId>.<iv>.<tag>.<ct>`)
 *    with zero-downtime key rotation.
 *  - Hybrid Post-Quantum signing & fail-closed verification combining
 *    classical Ed25519 + NIST FIPS 204 ML-DSA-65 (`Hybrid-Ed25519-MLDSA65`).
 *  - Durable key derivation: every key version is derived from the master
 *    secret with HKDF-SHA256 and a per-purpose info string, so a rotated key
 *    can be re-derived after a restart (envelopes never become unreadable) and
 *    no purpose can reuse another purpose's bytes.
 *
 * Scope: keys are per-tenant (F-11). Each organisation gets its own key
 * versions (`qtrust-kms-org-<orgId>-v<n>`) derived from the deployment
 * master secret with the full keyId in the HKDF info string, so org key
 * material is domain-separated and re-derivable after restart. The legacy
 * deployment-global ring (`qtrust-kms-v<n>`) remains for envelope
 * compatibility; enterprise routes sign/verify/rotate only through the
 * caller's org ring (see *ForOrg methods), and cross-org verification
 * fails closed.
 */

export interface ManagedKeyVersion {
  keyId: string;
  /** Owning organisation for per-tenant keys; absent on legacy global keys. */
  orgId?: string;
  createdAt: string;
  status: "active" | "decrypt-only";
  algorithm: "AES-256-GCM + Hybrid-Ed25519-MLDSA65";
  ed25519PublicKeyHex: string;
  mlDsa65PublicKeyHex: string;
}

interface InternalKeyMaterial {
  keyId: string;
  createdAt: string;
  status: "active" | "decrypt-only";
  kek: Buffer;
  ed25519Secret: Uint8Array;
  ed25519Public: Uint8Array;
  mlDsaSecret: Uint8Array;
  mlDsaPublic: Uint8Array;
}

interface PersistedKeyVersion {
  keyId: string;
  createdAt: string;
  status: "active" | "decrypt-only";
}

export interface HybridSignatureEnvelope {
  scheme: "Hybrid-Ed25519-MLDSA65";
  keyId: string;
  payloadSha256: string;
  ed25519SignatureHex: string;
  mlDsa65SignatureHex: string;
  ed25519PublicKeyHex: string;
  mlDsa65PublicKeyHex: string;
  signedAt: string;
}

const KEY_ID_PATTERN = /^qtrust-kms-(?:org-([A-Za-z0-9-]+)-)?v(\d+)$/;
const ORG_ID_PATTERN = /^[A-Za-z0-9-]+$/;
const KDF_SALT = Buffer.from("qtrust-kms-salt-v1", "utf8");

/** Organisation segment of a per-tenant keyId; null for legacy global keys. */
function orgOfKeyId(keyId: string): string | null {
  const m = KEY_ID_PATTERN.exec(keyId);
  return m?.[1] ?? null;
}

class EnterpriseKmsManager {
  private keys = new Map<string, InternalKeyMaterial>();
  private activeKeyId = "";
  /** Active key version per organisation (per-tenant rings, F-11). */
  private orgActiveKeyIds = new Map<string, string>();
  private masterSeed: Buffer = Buffer.alloc(0);
  private statePath = "";

  constructor() {
    this.initializeMasterKey();
  }

  /** HKDF-SHA256 domain-separated subkey derivation. */
  private derivePurpose(keyId: string, purpose: string): Buffer {
    const info = Buffer.from(`qtrust-kms/v1/${keyId}/${purpose}`, "utf8");
    const out = hkdfSync("sha256", this.masterSeed, KDF_SALT, info, 32);
    return Buffer.from(out);
  }

  private deriveKeyMaterial(
    keyId: string,
    createdAt: string = new Date().toISOString(),
    status: "active" | "decrypt-only" = "active",
  ): InternalKeyMaterial {
    const kek = this.derivePurpose(keyId, "kek");
    const edSeed = this.derivePurpose(keyId, "ed25519");
    const mlSeed = this.derivePurpose(keyId, "mldsa65");
    const ed25519Public = ed25519.getPublicKey(edSeed);
    const mlPair = ml_dsa65.keygen(mlSeed);
    return {
      keyId,
      createdAt,
      status,
      kek,
      ed25519Secret: edSeed,
      ed25519Public,
      mlDsaSecret: mlPair.secretKey,
      mlDsaPublic: mlPair.publicKey,
    };
  }

  private stateFilePath(): string {
    const explicit = process.env.QTRUST_KMS_STATE_PATH?.trim();
    if (explicit) return explicit;
    const dataDir = process.env.QTRUST_DATA_DIR?.trim() || path.join(tmpdir(), "qtrust-data");
    return path.join(dataDir, "kms-state.json");
  }

  private loadPersistedState(): PersistedKeyVersion[] {
    try {
      const raw = readFileSync(this.statePath, "utf8");
      const parsed = JSON.parse(raw) as { versions?: PersistedKeyVersion[] };
      if (!Array.isArray(parsed.versions)) return [];
      return parsed.versions.filter(
        (v) => typeof v.keyId === "string" && KEY_ID_PATTERN.test(v.keyId),
      );
    } catch {
      return [];
    }
  }

  private persistState(): void {
    try {
      mkdirSync(path.dirname(this.statePath), { recursive: true });
      const versions: PersistedKeyVersion[] = Array.from(this.keys.values())
        .map((k) => ({ keyId: k.keyId, createdAt: k.createdAt, status: k.status }))
        .sort((a, b) => this.versionOf(a.keyId) - this.versionOf(b.keyId));
      writeFileSync(
        this.statePath,
        JSON.stringify({ version: 1, versions }, null, 2),
        { mode: 0o600 },
      );
    } catch {
      // Persistence is best-effort; derivation from the master still makes any
      // created version recoverable after a restart.
    }
  }

  private versionOf(keyId: string): number {
    const m = KEY_ID_PATTERN.exec(keyId);
    return m ? Number(m[2]) : 0;
  }

  /** Highest stored version for a global (null) or per-org ring. */
  private maxVersionFor(orgId: string | null): number {
    return Math.max(
      0,
      ...Array.from(this.keys.keys())
        .filter((id) => orgOfKeyId(id) === orgId)
        .map((id) => this.versionOf(id)),
    );
  }

  private assertOrgId(orgId: string): void {
    if (!ORG_ID_PATTERN.test(orgId)) {
      throw new Error("Invalid organisation id for KMS key derivation");
    }
  }

  /** Active (or newly derived v1) key material for one organisation's ring. */
  private ensureOrgKey(orgId: string): InternalKeyMaterial {
    this.assertOrgId(orgId);
    const activeKeyId = this.orgActiveKeyIds.get(orgId);
    if (activeKeyId) {
      const existing = this.keys.get(activeKeyId);
      if (existing) return existing;
    }
    const keyId = `qtrust-kms-org-${orgId}-v1`;
    // First use of an org's ring: derive v1 as the active key (not the
    // decrypt-only status used when lazily re-deriving an unknown version).
    const mat = this.keys.get(keyId) ?? this.deriveKeyMaterial(keyId);
    mat.status = "active";
    this.keys.set(keyId, mat);
    this.orgActiveKeyIds.set(orgId, keyId);
    this.persistState();
    return mat;
  }

  /** All key versions belonging to one organisation's ring, oldest first. */
  listKeysForOrg(orgId: string): ManagedKeyVersion[] {
    this.assertOrgId(orgId);
    return Array.from(this.keys.values())
      .filter((k) => orgOfKeyId(k.keyId) === orgId)
      .sort((a, b) => this.versionOf(a.keyId) - this.versionOf(b.keyId))
      .map((k) => this.toPublicInfo(k));
  }

  rotateKeyForOrg(orgId: string): ManagedKeyVersion {
    this.assertOrgId(orgId);
    const current = this.ensureOrgKey(orgId);
    current.status = "decrypt-only";
    const maxVersion = this.maxVersionFor(orgId);
    const keyId = `qtrust-kms-org-${orgId}-v${maxVersion + 1}`;
    const mat = this.deriveKeyMaterial(keyId);
    this.keys.set(keyId, mat);
    this.orgActiveKeyIds.set(orgId, keyId);
    this.persistState();
    return this.toPublicInfo(mat);
  }

  private initializeMasterKey(): void {
    const envMaster = process.env.QTRUST_KMS_MASTER_KEY?.trim() ?? "";
    let seed: Buffer;
    if (/^[0-9a-fA-F]{64}$/.test(envMaster)) {
      if (!isExplicitLocalDevelopment() && envMaster.toLowerCase() === DEV_KMS_MASTER_KEY) {
        throw new Error("QTRUST_KMS_MASTER_KEY must not use the known development seed");
      }
      seed = Buffer.from(envMaster, "hex");
    } else if (!isExplicitLocalDevelopment()) {
      // Fail closed: an ephemeral key would silently lose every encrypted
      // envelope and signing identity on restart, and a non-production
      // NODE_ENV is not enough to opt into a throwaway dev master key.
      throw new Error(
        `QTRUST_KMS_MASTER_KEY (64 hex chars) must be configured outside explicit local development (set ${LOCAL_DEV_ENV}=1 for local runs)`,
      );
    } else {
      seed = Buffer.from(DEV_KMS_MASTER_KEY, "hex");
    }
    this.masterSeed = seed;
    this.statePath = this.stateFilePath();

    const persisted = this.loadPersistedState();
    if (persisted.length === 0) {
      const v1 = this.deriveKeyMaterial("qtrust-kms-v1");
      this.keys.set(v1.keyId, v1);
      this.activeKeyId = v1.keyId;
      this.persistState();
      return;
    }
    for (const v of persisted) {
      const mat = this.deriveKeyMaterial(v.keyId, v.createdAt, v.status);
      this.keys.set(v.keyId, mat);
      const orgId = orgOfKeyId(v.keyId);
      if (orgId && v.status === "active") this.orgActiveKeyIds.set(orgId, v.keyId);
    }
    // The legacy global ring is separate from per-tenant rings: only global
    // versions may become the global active key.
    const globalPersisted = persisted.filter((v) => orgOfKeyId(v.keyId) === null);
    const active = globalPersisted.find((v) => v.status === "active");
    this.activeKeyId = active?.keyId ?? globalPersisted[globalPersisted.length - 1]?.keyId ?? "";
    if (!this.activeKeyId) {
      const v1 = this.deriveKeyMaterial("qtrust-kms-v1");
      this.keys.set(v1.keyId, v1);
      this.activeKeyId = v1.keyId;
      this.persistState();
    }
  }

  /**
   * Resolve key material by id. Only versions that were created and loaded
   * from persisted state are resolvable. Deriving an arbitrary canonical id
   * on lookup let an attacker grow the key cache and caused CPU exhaustion;
   * forged/nonexistent ids are rejected without mutating state.
   */
  private resolveKey(keyId: string): InternalKeyMaterial | undefined {
    const existing = this.keys.get(keyId);
    if (existing) return existing;
    const match = KEY_ID_PATTERN.exec(keyId);
    if (!match) return undefined;
    const version = Number(match[2]);
    if (!Number.isSafeInteger(version) || version < 1) return undefined;
    const orgId = match[1] ?? null;
    if (version > this.maxVersionFor(orgId)) return undefined;
    // Known version range but no stored material: never synthesize a version
    // that no rotation/persisted state authorized.
    return undefined;
  }

  rotateKey(): ManagedKeyVersion {
    const prev = this.keys.get(this.activeKeyId);
    if (prev) prev.status = "decrypt-only";
    const maxVersion = this.maxVersionFor(null);
    const keyId = `qtrust-kms-v${maxVersion + 1}`;
    const mat = this.deriveKeyMaterial(keyId);
    this.keys.set(keyId, mat);
    this.activeKeyId = keyId;
    this.persistState();
    return this.toPublicInfo(mat);
  }

  listKeys(): ManagedKeyVersion[] {
    return Array.from(this.keys.values())
      .filter((k) => orgOfKeyId(k.keyId) === null)
      .sort((a, b) => this.versionOf(a.keyId) - this.versionOf(b.keyId))
      .map((k) => this.toPublicInfo(k));
  }

  private toPublicInfo(k: InternalKeyMaterial): ManagedKeyVersion {
    const orgId = orgOfKeyId(k.keyId);
    return {
      keyId: k.keyId,
      ...(orgId ? { orgId } : {}),
      createdAt: k.createdAt,
      status: k.status,
      algorithm: "AES-256-GCM + Hybrid-Ed25519-MLDSA65",
      ed25519PublicKeyHex: Buffer.from(k.ed25519Public).toString("hex"),
      mlDsa65PublicKeyHex: Buffer.from(k.mlDsaPublic).toString("hex"),
    };
  }

  /** Versioned AES-256-GCM envelope encryption. */
  encryptEnvelope(plaintext: string): string {
    const active = this.keys.get(this.activeKeyId)!;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", active.kek, iv, { authTagLength: 16 });
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      "enc",
      "v2",
      active.keyId,
      iv.toString("base64url"),
      tag.toString("base64url"),
      ct.toString("base64url"),
    ].join(".");
  }

  /** F-11: envelope-encrypt under one organisation's ring. Decryption is
   *  keyId-routed (decryptEnvelope), so org envelopes round-trip unchanged. */
  encryptForOrg(orgId: string, plaintext: string): string {
    const active = this.ensureOrgKey(orgId);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", active.kek, iv, { authTagLength: 16 });
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      "enc",
      "v2",
      active.keyId,
      iv.toString("base64url"),
      tag.toString("base64url"),
      ct.toString("base64url"),
    ].join(".");
  }

  /** Decrypt any active or rotated `enc.v2.*` envelope (durable across restart). */
  decryptEnvelope(envelope: string): string {
    const parts = envelope.split(".");
    if (parts.length !== 6 || parts[0] !== "enc" || parts[1] !== "v2") {
      throw new Error("Invalid KMS envelope format");
    }
    const [, , keyId, ivB64, tagB64, ctB64] = parts;
    const mat = this.resolveKey(keyId);
    if (!mat) throw new Error("Unknown KMS keyId");
    const decipher = createDecipheriv("aes-256-gcm", mat.kek, Buffer.from(ivB64, "base64url"), {
      authTagLength: 16,
    });
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    const pt = Buffer.concat([
      decipher.update(Buffer.from(ctB64, "base64url")),
      decipher.final(),
    ]);
    return pt.toString("utf8");
  }

  /** Sign payload with BOTH Ed25519 and NIST FIPS 204 ML-DSA-65. */
  signHybrid(payload: string): HybridSignatureEnvelope {
    return this.signWith(this.keys.get(this.activeKeyId)!, payload);
  }

  /** F-11: sign with the caller's per-tenant ring, never the global ring. */
  signHybridForOrg(orgId: string, payload: string): HybridSignatureEnvelope {
    return this.signWith(this.ensureOrgKey(orgId), payload);
  }

  private signWith(active: InternalKeyMaterial, payload: string): HybridSignatureEnvelope {
    const msgBytes = Buffer.from(payload, "utf8");
    const payloadSha256 = createHash("sha256").update(msgBytes).digest("hex");
    const edSig = ed25519.sign(msgBytes, active.ed25519Secret);
    const mlSig = ml_dsa65.sign(msgBytes, active.mlDsaSecret);
    return {
      scheme: "Hybrid-Ed25519-MLDSA65",
      keyId: active.keyId,
      payloadSha256,
      ed25519SignatureHex: Buffer.from(edSig).toString("hex"),
      mlDsa65SignatureHex: Buffer.from(mlSig).toString("hex"),
      ed25519PublicKeyHex: Buffer.from(active.ed25519Public).toString("hex"),
      mlDsa65PublicKeyHex: Buffer.from(active.mlDsaPublic).toString("hex"),
      signedAt: new Date().toISOString(),
    };
  }

  /** Fail-closed verification: BOTH classical Ed25519 AND PQC ML-DSA-65 must verify. */
  verifyHybrid(payload: string, envelope: HybridSignatureEnvelope): {
    valid: boolean;
    ed25519Valid: boolean;
    mlDsa65Valid: boolean;
    digestMatches: boolean;
    keyKnown: boolean;
    publicKeysMatch: boolean;
  } {
    try {
      const registered = this.resolveKey(envelope.keyId);
      const keyKnown = registered !== undefined;
      const publicKeysMatch =
        registered !== undefined &&
        envelope.ed25519PublicKeyHex === Buffer.from(registered.ed25519Public).toString("hex") &&
        envelope.mlDsa65PublicKeyHex === Buffer.from(registered.mlDsaPublic).toString("hex");
      if (!registered || !publicKeysMatch) {
        return {
          valid: false,
          ed25519Valid: false,
          mlDsa65Valid: false,
          digestMatches: false,
          keyKnown,
          publicKeysMatch,
        };
      }

      const msgBytes = Buffer.from(payload, "utf8");
      const actualDigest = createHash("sha256").update(msgBytes).digest("hex");
      const digestMatches = actualDigest === envelope.payloadSha256;
      const ed25519Valid = ed25519.verify(
        Buffer.from(envelope.ed25519SignatureHex, "hex"),
        msgBytes,
        registered.ed25519Public,
      );
      const mlDsa65Valid = ml_dsa65.verify(
        Buffer.from(envelope.mlDsa65SignatureHex, "hex"),
        msgBytes,
        registered.mlDsaPublic,
      );
      return {
        valid: digestMatches && ed25519Valid && mlDsa65Valid,
        ed25519Valid,
        mlDsa65Valid,
        digestMatches,
        keyKnown,
        publicKeysMatch,
      };
    } catch {
      return {
        valid: false,
        ed25519Valid: false,
        mlDsa65Valid: false,
        digestMatches: false,
        keyKnown: false,
        publicKeysMatch: false,
      };
    }
  }

  /**
   * F-11: fail-closed per-tenant verification. The envelope's keyId must
   * belong to the caller's org ring — a signature made by another tenant's
   * key (or the legacy global ring) never validates here, even when the
   * cryptography itself is sound.
   */
  verifyHybridForOrg(
    orgId: string,
    payload: string,
    envelope: HybridSignatureEnvelope,
  ): ReturnType<EnterpriseKmsManager["verifyHybrid"]> {
    if (!ORG_ID_PATTERN.test(orgId) || orgOfKeyId(envelope.keyId) !== orgId) {
      return {
        valid: false,
        ed25519Valid: false,
        mlDsa65Valid: false,
        digestMatches: false,
        keyKnown: false,
        publicKeysMatch: false,
      };
    }
    return this.verifyHybrid(payload, envelope);
  }
}

export const kmsManager = new EnterpriseKmsManager();
