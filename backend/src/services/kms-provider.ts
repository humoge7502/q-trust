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
 * Scope note (documented boundary): keys are currently global to the
 * deployment (single-tenant KMS). Multi-tenant per-org keys are a follow-up
 * (see reports/independent_cto_audit_2026-12-21/04_SECURITY_THREAT_MODEL.md S-6).
 */

export interface ManagedKeyVersion {
  keyId: string;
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

const KEY_ID_PATTERN = /^qtrust-kms-v(\d+)$/;
const KDF_SALT = Buffer.from("qtrust-kms-salt-v1", "utf8");

class EnterpriseKmsManager {
  private keys = new Map<string, InternalKeyMaterial>();
  private activeKeyId = "";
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
    return m ? Number(m[1]) : 0;
  }

  private initializeMasterKey(): void {
    const envMaster = process.env.QTRUST_KMS_MASTER_KEY?.trim() ?? "";
    const isProd = process.env.NODE_ENV === "production";
    let seed: Buffer;
    if (/^[0-9a-fA-F]{64}$/.test(envMaster)) {
      seed = Buffer.from(envMaster, "hex");
    } else if (isProd) {
      // Fail closed: an ephemeral production key would silently lose every
      // encrypted envelope and signing identity on restart.
      throw new Error(
        "QTRUST_KMS_MASTER_KEY (64 hex chars) must be configured in production",
      );
    } else {
      seed = createHash("sha256").update("qtrust-enterprise-kms-dev-v1").digest();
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
    }
    const active = persisted.find((v) => v.status === "active");
    this.activeKeyId = active?.keyId ?? persisted[persisted.length - 1].keyId;
  }

  /**
   * Resolve key material by id. Unknown version ids of the canonical form are
   * re-derived from the master secret (so rotation survives a restart); forged
   * ids are refused. Key identity is always derived, never trusted from input.
   */
  private resolveKey(keyId: string): InternalKeyMaterial | undefined {
    const existing = this.keys.get(keyId);
    if (existing) return existing;
    if (!KEY_ID_PATTERN.test(keyId)) return undefined;
    const mat = this.deriveKeyMaterial(keyId, new Date().toISOString(), "decrypt-only");
    this.keys.set(keyId, mat);
    return mat;
  }

  rotateKey(): ManagedKeyVersion {
    const prev = this.keys.get(this.activeKeyId);
    if (prev) prev.status = "decrypt-only";
    const maxVersion = Math.max(0, ...Array.from(this.keys.keys()).map((k) => this.versionOf(k)));
    const keyId = `qtrust-kms-v${maxVersion + 1}`;
    const mat = this.deriveKeyMaterial(keyId);
    this.keys.set(keyId, mat);
    this.activeKeyId = keyId;
    this.persistState();
    return this.toPublicInfo(mat);
  }

  listKeys(): ManagedKeyVersion[] {
    return Array.from(this.keys.values())
      .sort((a, b) => this.versionOf(a.keyId) - this.versionOf(b.keyId))
      .map((k) => this.toPublicInfo(k));
  }

  private toPublicInfo(k: InternalKeyMaterial): ManagedKeyVersion {
    return {
      keyId: k.keyId,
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
    const active = this.keys.get(this.activeKeyId)!;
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
}

export const kmsManager = new EnterpriseKmsManager();
