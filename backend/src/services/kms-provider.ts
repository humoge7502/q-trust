import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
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
 *  - Durable key material: new tenant key versions use random KEK/Ed25519/
 *    ML-DSA seeds wrapped with AES-256-GCM under an HKDF-derived wrapping key
 *    from the deployment master. Wrapped seeds, version status and active
 *    pointers are persisted to a mode-0600 state file with atomic replacement.
 *    Legacy deterministic versions remain readable/upgradeable.
 *
 * Scope: keys are per-tenant (F-11). Each organisation gets its own random
 * key material (`qtrust-kms-org-<orgId>-v<n>`) wrapped under the deployment
 * master, so one tenant's seed cannot be re-derived from another ring or from
 * the key id alone. The legacy deployment-global ring (`qtrust-kms-v<n>`)
 * remains for envelope compatibility; enterprise routes sign/verify/rotate
 * only through the caller's org ring (see *ForOrg methods), and cross-org
 * verification fails closed.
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
  mlDsaSeed: Buffer;
  mlDsaSecret: Uint8Array;
  mlDsaPublic: Uint8Array;
}

interface WrappedKeyMaterial {
  iv: string;
  tag: string;
  ciphertext: string;
}

interface PersistedKeyVersion {
  keyId: string;
  createdAt: string;
  status: "active" | "decrypt-only";
  wrapped?: WrappedKeyMaterial;
}

interface PersistedKmsState {
  version: number;
  versions: PersistedKeyVersion[];
  activeKeyId?: string;
  orgActiveKeyIds?: Record<string, string>;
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
      mlDsaSeed: Buffer.from(mlSeed),
      mlDsaSecret: mlPair.secretKey,
      mlDsaPublic: mlPair.publicKey,
    };
  }

  /** Fresh random material for a tenant key version; only the wrapped seeds persist. */
  private generateKeyMaterial(
    keyId: string,
    createdAt: string = new Date().toISOString(),
    status: "active" | "decrypt-only" = "active",
  ): InternalKeyMaterial {
    const kek = randomBytes(32);
    const edSeed = randomBytes(32);
    const mlSeed = randomBytes(32);
    const ed25519Public = ed25519.getPublicKey(edSeed);
    const mlPair = ml_dsa65.keygen(mlSeed);
    return {
      keyId,
      createdAt,
      status,
      kek,
      ed25519Secret: edSeed,
      ed25519Public,
      mlDsaSeed: mlSeed,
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

  private wrappingKey(): Buffer {
    return Buffer.from(
      hkdfSync(
        "sha256",
        this.masterSeed,
        KDF_SALT,
        Buffer.from("qtrust-kms/v2/root-wrap", "utf8"),
        32,
      ),
    );
  }

  private wrapKeyMaterial(k: InternalKeyMaterial): WrappedKeyMaterial {
    const plaintext = Buffer.from(
      JSON.stringify({
        kek: k.kek.toString("base64url"),
        ed25519Seed: Buffer.from(k.ed25519Secret).toString("base64url"),
        mlDsaSeed: k.mlDsaSeed.toString("base64url"),
      }),
      "utf8",
    );
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.wrappingKey(), iv, {
      authTagLength: 16,
    });
    cipher.setAAD(Buffer.from(`qtrust-kms/v2/${k.keyId}`, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return {
      iv: iv.toString("base64url"),
      tag: cipher.getAuthTag().toString("base64url"),
      ciphertext: ciphertext.toString("base64url"),
    };
  }

  private unwrapKeyMaterial(
    keyId: string,
    createdAt: string,
    status: "active" | "decrypt-only",
    wrapped: WrappedKeyMaterial,
  ): InternalKeyMaterial {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.wrappingKey(),
      Buffer.from(wrapped.iv, "base64url"),
      { authTagLength: 16 },
    );
    decipher.setAAD(Buffer.from(`qtrust-kms/v2/${keyId}`, "utf8"));
    decipher.setAuthTag(Buffer.from(wrapped.tag, "base64url"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(wrapped.ciphertext, "base64url")),
      decipher.final(),
    ]);
    const parsed = JSON.parse(plaintext.toString("utf8")) as {
      kek?: unknown;
      ed25519Seed?: unknown;
      mlDsaSeed?: unknown;
    };
    if (
      typeof parsed.kek !== "string" ||
      typeof parsed.ed25519Seed !== "string" ||
      typeof parsed.mlDsaSeed !== "string"
    ) {
      throw new Error("Persisted KMS key material is malformed");
    }
    const kek = Buffer.from(parsed.kek, "base64url");
    const edSeed = Buffer.from(parsed.ed25519Seed, "base64url");
    const mlSeed = Buffer.from(parsed.mlDsaSeed, "base64url");
    if (kek.length !== 32 || edSeed.length !== 32 || mlSeed.length !== 32) {
      throw new Error("Persisted KMS key material has an invalid length");
    }
    const ed25519Public = ed25519.getPublicKey(edSeed);
    const mlPair = ml_dsa65.keygen(mlSeed);
    return {
      keyId,
      createdAt,
      status,
      kek,
      ed25519Secret: edSeed,
      ed25519Public,
      mlDsaSeed: mlSeed,
      mlDsaSecret: mlPair.secretKey,
      mlDsaPublic: mlPair.publicKey,
    };
  }

  private loadPersistedState(): PersistedKmsState | null {
    let raw: string;
    try {
      raw = readFileSync(this.statePath, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error("Unable to read KMS state file");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("KMS state file is not valid JSON");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("KMS state file has an invalid shape");
    }
    const record = parsed as Record<string, unknown>;
    if (!Array.isArray(record.versions) || record.versions.length === 0) {
      throw new Error("KMS state file contains no key versions");
    }
    const versions: PersistedKeyVersion[] = record.versions.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error("KMS state file contains invalid key metadata");
      }
      const candidate = entry as Record<string, unknown>;
      if (
        typeof candidate.keyId !== "string" ||
        !KEY_ID_PATTERN.test(candidate.keyId) ||
        typeof candidate.createdAt !== "string" ||
        (candidate.status !== "active" && candidate.status !== "decrypt-only")
      ) {
        throw new Error("KMS state file contains invalid key metadata");
      }
      let wrapped: WrappedKeyMaterial | undefined;
      if (candidate.wrapped !== undefined) {
        const rawWrapped = candidate.wrapped as Record<string, unknown> | null;
        if (
          !rawWrapped ||
          typeof rawWrapped !== "object" ||
          typeof rawWrapped.iv !== "string" ||
          typeof rawWrapped.tag !== "string" ||
          typeof rawWrapped.ciphertext !== "string"
        ) {
          throw new Error("KMS state file contains invalid wrapped key material");
        }
        wrapped = {
          iv: rawWrapped.iv,
          tag: rawWrapped.tag,
          ciphertext: rawWrapped.ciphertext,
        };
      }
      return {
        keyId: candidate.keyId,
        createdAt: candidate.createdAt,
        status: candidate.status,
        ...(wrapped ? { wrapped } : {}),
      };
    });
    const activeKeyId =
      typeof record.activeKeyId === "string" ? record.activeKeyId : undefined;
    const orgActiveKeyIds: Record<string, string> = {};
    if (
      record.orgActiveKeyIds &&
      typeof record.orgActiveKeyIds === "object" &&
      !Array.isArray(record.orgActiveKeyIds)
    ) {
      for (const [orgId, keyId] of Object.entries(
        record.orgActiveKeyIds as Record<string, unknown>,
      )) {
        if (ORG_ID_PATTERN.test(orgId) && typeof keyId === "string") {
          orgActiveKeyIds[orgId] = keyId;
        }
      }
    }
    return {
      version: typeof record.version === "number" ? record.version : 1,
      versions,
      activeKeyId,
      orgActiveKeyIds,
    };
  }

  private persistState(): void {
    const versions = Array.from(this.keys.values())
      .map((k) => ({
        keyId: k.keyId,
        createdAt: k.createdAt,
        status: k.status,
        wrapped: this.wrapKeyMaterial(k),
      }))
      .sort((a, b) => a.keyId.localeCompare(b.keyId));
    const payload: PersistedKmsState = {
      version: 2,
      activeKeyId: this.activeKeyId,
      orgActiveKeyIds: Object.fromEntries(this.orgActiveKeyIds),
      versions,
    };
    const tempPath = `${this.statePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      mkdirSync(path.dirname(this.statePath), { recursive: true });
      writeFileSync(tempPath, JSON.stringify(payload, null, 2), { mode: 0o600 });
      renameSync(tempPath, this.statePath);
    } catch (err) {
      try {
        unlinkSync(tempPath);
      } catch {
        // The temp file may not exist; preserve the original write failure.
      }
      throw new Error(`Unable to persist KMS state: ${(err as Error).message}`);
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

  /** Active (or newly generated) key material for one organisation's ring. */
  private ensureOrgKey(orgId: string): InternalKeyMaterial {
    this.assertOrgId(orgId);
    const activeKeyId = this.orgActiveKeyIds.get(orgId);
    if (activeKeyId) {
      const existing = this.keys.get(activeKeyId);
      if (existing) return existing;
    }
    const previousActive = this.orgActiveKeyIds.get(orgId) ?? null;
    const keyId = `qtrust-kms-org-${orgId}-v${this.maxVersionFor(orgId) + 1}`;
    const mat = this.generateKeyMaterial(keyId);
    this.keys.set(keyId, mat);
    this.orgActiveKeyIds.set(orgId, keyId);
    try {
      this.persistState();
    } catch (err) {
      this.keys.delete(keyId);
      if (previousActive) this.orgActiveKeyIds.set(orgId, previousActive);
      else this.orgActiveKeyIds.delete(orgId);
      throw err;
    }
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
    const previousActive = this.orgActiveKeyIds.get(orgId) ?? current.keyId;
    const previousStatus = current.status;
    current.status = "decrypt-only";
    const maxVersion = this.maxVersionFor(orgId);
    const keyId = `qtrust-kms-org-${orgId}-v${maxVersion + 1}`;
    const mat = this.generateKeyMaterial(keyId);
    this.keys.set(keyId, mat);
    this.orgActiveKeyIds.set(orgId, keyId);
    try {
      this.persistState();
    } catch (err) {
      current.status = previousStatus;
      this.keys.delete(keyId);
      this.orgActiveKeyIds.set(orgId, previousActive);
      throw err;
    }
    return this.toPublicInfo(mat);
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

    const persistedState = this.loadPersistedState();
    const persisted = persistedState?.versions ?? [];
    if (persisted.length === 0) {
      const v1 = this.deriveKeyMaterial("qtrust-kms-v1");
      this.keys.set(v1.keyId, v1);
      this.activeKeyId = v1.keyId;
      this.persistState();
      return;
    }
    for (const v of persisted) {
      let mat: InternalKeyMaterial;
      if (v.wrapped) {
        mat = this.unwrapKeyMaterial(v.keyId, v.createdAt, v.status, v.wrapped);
      } else {
        if ((persistedState?.version ?? 1) >= 2) {
          throw new Error(`KMS state version 2 key ${v.keyId} is missing wrapped key material`);
        }
        mat = this.deriveKeyMaterial(v.keyId, v.createdAt, v.status);
      }
      this.keys.set(v.keyId, mat);
      const orgId = orgOfKeyId(v.keyId);
      if (orgId && v.status === "active") this.orgActiveKeyIds.set(orgId, v.keyId);
    }
    for (const [orgId, keyId] of Object.entries(persistedState?.orgActiveKeyIds ?? {})) {
      if (this.keys.has(keyId) && orgOfKeyId(keyId) === orgId) {
        this.orgActiveKeyIds.set(orgId, keyId);
      }
    }
    // The legacy global ring is separate from per-tenant rings: only global
    // versions may become the global active key.
    const globalPersisted = persisted.filter((v) => orgOfKeyId(v.keyId) === null);
    const active = globalPersisted.find((v) => v.status === "active");
    const explicitGlobal = persistedState?.activeKeyId;
    this.activeKeyId =
      explicitGlobal &&
      this.keys.has(explicitGlobal) &&
      orgOfKeyId(explicitGlobal) === null
        ? explicitGlobal
        : active?.keyId ?? globalPersisted[globalPersisted.length - 1]?.keyId ?? "";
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
    const previousActive = this.activeKeyId;
    const previousStatus = prev?.status;
    if (prev) prev.status = "decrypt-only";
    const maxVersion = this.maxVersionFor(null);
    const keyId = `qtrust-kms-v${maxVersion + 1}`;
    const mat = this.deriveKeyMaterial(keyId);
    this.keys.set(keyId, mat);
    this.activeKeyId = keyId;
    try {
      this.persistState();
    } catch (err) {
      this.keys.delete(keyId);
      this.activeKeyId = previousActive;
      if (prev && previousStatus) prev.status = previousStatus;
      throw err;
    }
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
