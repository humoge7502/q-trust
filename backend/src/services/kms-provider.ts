import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { ed25519 } from "@noble/curves/ed25519";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { FileKmsStateStore } from "./kms-file-store.js";
import {
  GLOBAL_RING_ID,
  KEY_ID_PATTERN,
  ORG_ID_PATTERN,
  PostgresKmsStateStore,
  keyIdForRing,
  ringIdOfKeyId,
  type KmsPgPool,
  type KmsStateStore,
  type StoredKeyVersion,
  type WrappedKeyMaterial,
} from "./kms-state-store.js";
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
 *  - Durable key material: new tenant key versions use random KEK/Ed25519/
 *    ML-DSA seeds wrapped with AES-256-GCM under an HKDF-derived wrapping key
 *    from the deployment master. Production persists wrapped seeds, version
 *    status and active pointers in PostgreSQL; allocation and rotation run in
 *    a transaction under a per-ring advisory + row lock so replicas converge
 *    on one key per version and rotations cannot overwrite newer state.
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

export interface KmsManagerOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  /** Test seam: explicit durable store. */
  store?: KmsStateStore;
  /** Test seam: explicit PostgreSQL pool implementing the minimal query shape. */
  pool?: KmsPgPool;
}

const KDF_SALT = Buffer.from("qtrust-kms-salt-v1", "utf8");
const { Pool } = pg;

/** Organisation segment of a per-tenant keyId; null for legacy global keys. */
function orgOfKeyId(keyId: string): string | null {
  const match = KEY_ID_PATTERN.exec(keyId);
  return match?.[1] ?? null;
}

function resolveMasterSeed(env: NodeJS.ProcessEnv): Buffer {
  const envMaster = env.QTRUST_KMS_MASTER_KEY?.trim() ?? "";
  if (/^[0-9a-fA-F]{64}$/.test(envMaster)) {
    if (!isExplicitLocalDevelopment(env) && envMaster.toLowerCase() === DEV_KMS_MASTER_KEY) {
      throw new Error("QTRUST_KMS_MASTER_KEY must not use the known development seed");
    }
    return Buffer.from(envMaster, "hex");
  }
  if (!isExplicitLocalDevelopment(env)) {
    // Fail closed: an ephemeral key would silently lose every encrypted
    // envelope and signing identity on restart, and a non-production
    // NODE_ENV is not enough to opt into a throwaway dev master key.
    throw new Error(
      `QTRUST_KMS_MASTER_KEY (64 hex chars) must be configured outside explicit local development (set ${LOCAL_DEV_ENV}=1 for local runs)`,
    );
  }
  return Buffer.from(DEV_KMS_MASTER_KEY, "hex");
}

function resolveStatePath(env: NodeJS.ProcessEnv): string {
  const explicit = env.QTRUST_KMS_STATE_PATH?.trim();
  if (explicit) return explicit;
  const dataDir = env.QTRUST_DATA_DIR?.trim() || path.join(tmpdir(), "qtrust-data");
  return path.join(dataDir, "kms-state.json");
}

export class EnterpriseKmsManager {
  private readonly keys = new Map<string, InternalKeyMaterial>();
  private readonly masterSeed: Buffer;
  private readonly store: KmsStateStore;
  private readonly now: () => Date;
  private readyPromise: Promise<void> | null = null;
  private readonly ownedPool: InstanceType<typeof Pool> | null = null;

  constructor(options: KmsManagerOptions = {}) {
    const env = options.env ?? process.env;
    this.now = options.now ?? (() => new Date());
    this.masterSeed = resolveMasterSeed(env);
    const legacyStatePath =
      env.QTRUST_KMS_STATE_PATH?.trim() || env.QTRUST_DATA_DIR?.trim()
        ? resolveStatePath(env)
        : null;
    if (options.store) {
      this.store = options.store;
    } else if (options.pool) {
      this.store = new PostgresKmsStateStore(
        options.pool,
        env.QTRUST_KMS_INIT_MODE,
        legacyStatePath,
        this.now,
      );
    } else {
      const pgUrl = (env.QTRUST_PG_URL ?? env.DATABASE_URL ?? "").trim();
      if (pgUrl) {
        const pool = new Pool({
          connectionString: pgUrl,
          max: 3,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 10_000,
          keepAlive: true,
        });
        pool.on("error", (err) => {
          console.error(`[pg] KMS state pool recycled an idle client: ${err.message}`);
        });
        this.ownedPool = pool;
        this.store = new PostgresKmsStateStore(
          pool as unknown as KmsPgPool,
          env.QTRUST_KMS_INIT_MODE,
          legacyStatePath,
          this.now,
        );
      } else {
        if (env.NODE_ENV === "production") {
          throw new Error(
            "QTRUST_PG_URL is required in production so KMS key state is shared across replicas",
          );
        }
        this.store = new FileKmsStateStore(
          resolveStatePath(env),
          env.QTRUST_KMS_INIT_MODE,
          this.now,
        );
      }
    }
  }

  /**
   * Initialise the durable store. Idempotent; all public KMS operations await
   * this before touching key material. Server boot awaits it explicitly so a
   * missing table/state fails closed before traffic is served.
   */
  ready(): Promise<void> {
    if (!this.readyPromise) {
      this.readyPromise = this.initialize().catch((err) => {
        this.readyPromise = null;
        throw err;
      });
    }
    return this.readyPromise;
  }

  private async initialize(): Promise<void> {
    const { needsBootstrap } = await this.store.init({
      wrapLegacyKey: (row) => {
        const material = this.deriveKeyMaterial(row.keyId, row.createdAt, row.status);
        return this.wrapKeyMaterial(material);
      },
    });
    if (needsBootstrap) {
      await this.store.getOrCreateActiveKey(GLOBAL_RING_ID, (version) =>
        this.createKeyForRing(GLOBAL_RING_ID, version, true),
      );
    }
    const global = await this.store.getActiveKey(GLOBAL_RING_ID);
    if (!global) throw new Error("KMS global key ring is not initialized");
    // Validate every persisted row at boot: a tampered wrapped seed, wrong
    // master key, or inconsistent active pointer fails closed now rather than
    // mid-request.
    for (const row of await this.store.listAllKeys()) {
      await this.materialFor(row);
    }
  }

  /** Close the owned PostgreSQL pool (tests / graceful shutdown). */
  async close(): Promise<void> {
    if (this.ownedPool) await this.ownedPool.end();
  }

  /** HKDF-SHA256 domain-separated subkey derivation for legacy v1 keys. */
  private derivePurpose(keyId: string, purpose: string): Buffer {
    const info = Buffer.from(`qtrust-kms/v1/${keyId}/${purpose}`, "utf8");
    const out = hkdfSync("sha256", this.masterSeed, KDF_SALT, info, 32);
    return Buffer.from(out);
  }

  private deriveKeyMaterial(
    keyId: string,
    createdAt: string = this.now().toISOString(),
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

  /** Fresh random material for a key version; only the wrapped seeds persist. */
  private generateKeyMaterial(
    keyId: string,
    createdAt: string = this.now().toISOString(),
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

  private createKeyForRing(
    ringId: string,
    version: number,
    legacyGlobalV1: boolean = false,
  ): StoredKeyVersion {
    const keyId = keyIdForRing(ringId, version);
    const createdAt = this.now().toISOString();
    const material =
      legacyGlobalV1 && ringId === GLOBAL_RING_ID && version === 1
        ? this.deriveKeyMaterial(keyId, createdAt, "active")
        : this.generateKeyMaterial(keyId, createdAt, "active");
    return {
      keyId,
      ringId,
      version,
      createdAt,
      status: "active",
      wrapped: this.wrapKeyMaterial(material),
    };
  }

  private async materialFor(row: StoredKeyVersion): Promise<InternalKeyMaterial> {
    const cached = this.keys.get(row.keyId);
    if (cached) return cached;
    const material = this.unwrapKeyMaterial(row.keyId, row.createdAt, row.status, row.wrapped);
    this.keys.set(row.keyId, material);
    return material;
  }

  private toPublicInfo(row: StoredKeyVersion, material: InternalKeyMaterial): ManagedKeyVersion {
    const orgId = orgOfKeyId(row.keyId);
    return {
      keyId: row.keyId,
      ...(orgId ? { orgId } : {}),
      createdAt: row.createdAt,
      status: row.status,
      algorithm: "AES-256-GCM + Hybrid-Ed25519-MLDSA65",
      ed25519PublicKeyHex: Buffer.from(material.ed25519Public).toString("hex"),
      mlDsa65PublicKeyHex: Buffer.from(material.mlDsaPublic).toString("hex"),
    };
  }

  private assertOrgId(orgId: string): void {
    if (!ORG_ID_PATTERN.test(orgId)) {
      throw new Error("Invalid organisation id for KMS key derivation");
    }
  }

  /** All key versions belonging to one organisation's ring, oldest first. */
  async listKeysForOrg(orgId: string): Promise<ManagedKeyVersion[]> {
    this.assertOrgId(orgId);
    await this.ready();
    const rows = await this.store.listKeys(orgId);
    const result: ManagedKeyVersion[] = [];
    for (const row of rows) {
      result.push(this.toPublicInfo(row, await this.materialFor(row)));
    }
    return result;
  }

  async rotateKeyForOrg(orgId: string): Promise<ManagedKeyVersion> {
    this.assertOrgId(orgId);
    await this.ready();
    const row = await this.store.rotateRing(orgId, (version) =>
      this.createKeyForRing(orgId, version),
    );
    return this.toPublicInfo(row, await this.materialFor(row));
  }

  /** Active (or newly generated) key material for one organisation's ring. */
  private async ensureOrgKey(orgId: string): Promise<StoredKeyVersion> {
    this.assertOrgId(orgId);
    await this.ready();
    return this.store.getOrCreateActiveKey(orgId, (version) =>
      this.createKeyForRing(orgId, version),
    );
  }

  async resolveKey(keyId: string): Promise<StoredKeyVersion | null> {
    await this.ready();
    return this.store.getKey(keyId);
  }

  async rotateKey(): Promise<ManagedKeyVersion> {
    await this.ready();
    const row = await this.store.rotateRing(GLOBAL_RING_ID, (version) =>
      this.createKeyForRing(GLOBAL_RING_ID, version),
    );
    return this.toPublicInfo(row, await this.materialFor(row));
  }

  async listKeys(): Promise<ManagedKeyVersion[]> {
    await this.ready();
    const rows = await this.store.listKeys(GLOBAL_RING_ID);
    const result: ManagedKeyVersion[] = [];
    for (const row of rows) {
      result.push(this.toPublicInfo(row, await this.materialFor(row)));
    }
    return result;
  }

  /** Versioned AES-256-GCM envelope encryption. */
  async encryptEnvelope(plaintext: string): Promise<string> {
    await this.ready();
    const active = await this.store.getOrCreateActiveKey(GLOBAL_RING_ID, (version) =>
      this.createKeyForRing(GLOBAL_RING_ID, version, true),
    );
    const material = await this.materialFor(active);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", material.kek, iv, { authTagLength: 16 });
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
  async encryptForOrg(orgId: string, plaintext: string): Promise<string> {
    const active = await this.ensureOrgKey(orgId);
    const material = await this.materialFor(active);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", material.kek, iv, { authTagLength: 16 });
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
  async decryptEnvelope(envelope: string): Promise<string> {
    await this.ready();
    const parts = envelope.split(".");
    if (parts.length !== 6 || parts[0] !== "enc" || parts[1] !== "v2") {
      throw new Error("Invalid KMS envelope format");
    }
    const [, , keyId, ivB64, tagB64, ctB64] = parts;
    const row = await this.store.getKey(keyId);
    if (!row) throw new Error("Unknown KMS keyId");
    const material = await this.materialFor(row);
    const decipher = createDecipheriv("aes-256-gcm", material.kek, Buffer.from(ivB64, "base64url"), {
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
  async signHybrid(payload: string): Promise<HybridSignatureEnvelope> {
    await this.ready();
    const active = await this.store.getOrCreateActiveKey(GLOBAL_RING_ID, (version) =>
      this.createKeyForRing(GLOBAL_RING_ID, version, true),
    );
    return this.signWith(await this.materialFor(active), payload);
  }

  /** F-11: sign with the caller's per-tenant ring, never the global ring. */
  async signHybridForOrg(orgId: string, payload: string): Promise<HybridSignatureEnvelope> {
    const active = await this.ensureOrgKey(orgId);
    return this.signWith(await this.materialFor(active), payload);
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
      signedAt: this.now().toISOString(),
    };
  }

  /** Fail-closed verification: BOTH classical Ed25519 AND PQC ML-DSA-65 must verify. */
  async verifyHybrid(payload: string, envelope: HybridSignatureEnvelope): Promise<{
    valid: boolean;
    ed25519Valid: boolean;
    mlDsa65Valid: boolean;
    digestMatches: boolean;
    keyKnown: boolean;
    publicKeysMatch: boolean;
  }> {
    try {
      await this.ready();
      const row = await this.store.getKey(envelope.keyId);
      const keyKnown = row !== null;
      if (!row) {
        return {
          valid: false,
          ed25519Valid: false,
          mlDsa65Valid: false,
          digestMatches: false,
          keyKnown,
          publicKeysMatch: false,
        };
      }
      let registered: InternalKeyMaterial;
      try {
        registered = await this.materialFor(row);
      } catch {
        return {
          valid: false,
          ed25519Valid: false,
          mlDsa65Valid: false,
          digestMatches: false,
          keyKnown,
          publicKeysMatch: false,
        };
      }
      const publicKeysMatch =
        envelope.ed25519PublicKeyHex === Buffer.from(registered.ed25519Public).toString("hex") &&
        envelope.mlDsa65PublicKeyHex === Buffer.from(registered.mlDsaPublic).toString("hex");
      if (!publicKeysMatch) {
        return {
          valid: false,
          ed25519Valid: false,
          mlDsa65Valid: false,
          digestMatches: false,
          keyKnown,
          publicKeysMatch: false,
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
  async verifyHybridForOrg(
    orgId: string,
    payload: string,
    envelope: HybridSignatureEnvelope,
  ): Promise<Awaited<ReturnType<EnterpriseKmsManager["verifyHybrid"]>>> {
    if (!ORG_ID_PATTERN.test(orgId) || ringIdOfKeyId(envelope.keyId) !== orgId) {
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
