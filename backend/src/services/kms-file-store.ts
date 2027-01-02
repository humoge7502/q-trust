import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  GLOBAL_RING_ID,
  KEY_ID_PATTERN,
  ORG_ID_PATTERN,
  parseInitMode,
  ringIdOfKeyId,
  validateKeyForRing,
  validateWrapped,
  versionOfKeyId,
  type KeyStatus,
  type KmsInitMode,
  type KmsStateStore,
  type KmsStateStoreInitOptions,
  type StoredKeyVersion,
  type WrappedKeyMaterial,
} from "./kms-state-store.js";

interface FileState {
  version: number;
  versions: Array<{
    keyId: string;
    createdAt: string;
    status: KeyStatus;
    wrapped?: WrappedKeyMaterial;
  }>;
  activeKeyId?: string;
  orgActiveKeyIds?: Record<string, string>;
}

interface FileRing {
  activeKeyId: string;
  nextVersion: number;
  keys: Map<string, StoredKeyVersion>;
}

const LOCK_SUFFIX = ".lock";
const INITIALIZED_SUFFIX = ".initialized";

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Single-host, single-process file-backed KMS state. Cross-replica
 * deployments must use the PostgreSQL store; an exclusive lock file makes a
 * second process sharing the same volume fail closed instead of silently
 * creating a divergent key.
 */
export class FileKmsStateStore implements KmsStateStore {
  readonly mode = "file" as const;
  private readonly rings = new Map<string, FileRing>();
  private readonly initMode: KmsInitMode;
  private initialized = false;

  constructor(
    private readonly statePath: string,
    initModeRaw: string | undefined = undefined,
    private readonly now: () => Date = () => new Date(),
    private readonly readOnlyImport: boolean = false,
  ) {
    this.initMode = parseInitMode(initModeRaw);
  }

  private markerPath(): string {
    return `${this.statePath}${INITIALIZED_SUFFIX}`;
  }

  private lockPath(): string {
    return `${this.statePath}${LOCK_SUFFIX}`;
  }

  private writeMarker(): void {
    if (existsSync(this.markerPath())) return;
    const markerFd = openSync(this.markerPath(), "w", 0o600);
    try {
      writeFileSync(
        markerFd,
        JSON.stringify({ version: 2, initializedAt: this.now().toISOString() }),
      );
      fsyncSync(markerFd);
    } finally {
      closeSync(markerFd);
    }
  }

  private acquireProcessLock(): void {
    const lockPath = this.lockPath();
    try {
      mkdirSync(path.dirname(lockPath), { recursive: true });
    } catch {
      throw new Error("Unable to create KMS state directory");
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const fd = openSync(lockPath, "wx", 0o600);
        try {
          writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: this.now().toISOString() }));
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
          throw new Error(`Unable to lock KMS state file: ${(err as Error).message}`);
        }
        let owner: { pid?: unknown } = {};
        try {
          owner = JSON.parse(readFileSync(lockPath, "utf8")) as { pid?: unknown };
        } catch {
          // An unreadable lock is treated as a stale/corrupt lock below.
        }
        const pid = typeof owner.pid === "number" ? owner.pid : 0;
        if (pid === process.pid) return;
        if (isProcessAlive(pid)) {
          throw new Error(
            "KMS state file is already locked by another process. File-backed KMS state is single-writer; configure PostgreSQL shared KMS state for multiple replicas.",
          );
        }
        // Dead process left a stale lock. Remove it and retry once.
        try {
          unlinkSync(lockPath);
        } catch {
          throw new Error("Unable to remove stale KMS state lock");
        }
      }
    }
    throw new Error("Unable to acquire KMS state lock");
  }

  async init(options: KmsStateStoreInitOptions = {}): Promise<{ needsBootstrap: boolean }> {
    if (this.initialized) return { needsBootstrap: false };
    if (!this.readOnlyImport) this.acquireProcessLock();
    let raw: string | null = null;
    try {
      raw = readFileSync(this.statePath, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error("Unable to read KMS state file");
      }
    }
    if (raw === null) {
      if (existsSync(this.markerPath())) {
        throw new Error(
          "KMS state file is missing for an established deployment; refusing to create fresh key material",
        );
      }
      if (this.initMode !== "bootstrap") {
        throw new Error(
          "KMS state file is missing; set QTRUST_KMS_INIT_MODE=bootstrap only for a fresh deployment",
        );
      }
      this.initialized = true;
      return { needsBootstrap: true };
    }
    this.loadState(raw, options);
    // Record that this state path was initialized even if this deployment is
    // read-mostly and never rotates again; a later deletion of the state file
    // must fail closed rather than look like a brand-new deployment.
    if (!this.readOnlyImport) this.writeMarker();
    this.initialized = true;
    return { needsBootstrap: false };
  }

  private loadState(raw: string, options: KmsStateStoreInitOptions): void {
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
    const stateVersion = typeof record.version === "number" ? record.version : 1;
    const versions: FileState["versions"] = record.versions.map((entry) => {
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
        wrapped = validateWrapped(candidate.wrapped);
      } else if (stateVersion >= 2) {
        throw new Error(
          `KMS state version 2 key ${candidate.keyId} is missing wrapped key material`,
        );
      }
      return {
        keyId: candidate.keyId,
        createdAt: candidate.createdAt,
        status: candidate.status,
        ...(wrapped ? { wrapped } : {}),
      };
    });

    const orgActiveKeyIds = new Map<string, string>();
    if (record.orgActiveKeyIds !== undefined) {
      if (
        !record.orgActiveKeyIds ||
        typeof record.orgActiveKeyIds !== "object" ||
        Array.isArray(record.orgActiveKeyIds)
      ) {
        throw new Error("KMS state file has invalid organisation active pointers");
      }
      for (const [orgId, keyId] of Object.entries(
        record.orgActiveKeyIds as Record<string, unknown>,
      )) {
        if (!ORG_ID_PATTERN.test(orgId) || typeof keyId !== "string") {
          throw new Error("KMS state file has invalid organisation active pointers");
        }
        orgActiveKeyIds.set(orgId, keyId);
      }
    }
    const globalActiveKeyId =
      typeof record.activeKeyId === "string" ? record.activeKeyId : undefined;

    for (const version of versions) {
      const ringId = ringIdOfKeyId(version.keyId);
      if (!ringId) throw new Error("KMS state file contains invalid key metadata");
      const versionNumber = versionOfKeyId(version.keyId);
      if (!Number.isSafeInteger(versionNumber) || versionNumber < 1) {
        throw new Error("KMS state file contains invalid key metadata");
      }
      let ring = this.rings.get(ringId);
      if (!ring) {
        ring = { activeKeyId: "", nextVersion: 1, keys: new Map() };
        this.rings.set(ringId, ring);
      }
      if (ring.keys.has(version.keyId)) {
        throw new Error("KMS state file contains duplicate key versions");
      }
      let wrapped = version.wrapped;
      if (!wrapped) {
        const legacy: StoredKeyVersion = {
          keyId: version.keyId,
          ringId,
          version: versionNumber,
          createdAt: version.createdAt,
          status: version.status,
          wrapped: { iv: "", tag: "", ciphertext: "" },
        };
        if (!options.wrapLegacyKey) {
          throw new Error(
            "Legacy KMS state has no wrapped material and no migration callback was provided",
          );
        }
        wrapped = options.wrapLegacyKey(legacy);
        validateWrapped(wrapped);
      }
      ring.keys.set(version.keyId, {
        keyId: version.keyId,
        ringId,
        version: versionNumber,
        createdAt: version.createdAt,
        status: version.status,
        wrapped,
      });
    }

    if (!this.rings.has(GLOBAL_RING_ID)) {
      throw new Error("KMS state file is missing the global key ring");
    }
    for (const [ringId, ring] of this.rings) {
      const activeKeys = Array.from(ring.keys.values()).filter((key) => key.status === "active");
      const explicit = ringId === GLOBAL_RING_ID ? globalActiveKeyId : orgActiveKeyIds.get(ringId);
      if (explicit !== undefined) {
        const pointed = ring.keys.get(explicit);
        if (!pointed || pointed.status !== "active") {
          throw new Error(`KMS state active pointer for ${ringId} is invalid`);
        }
        ring.activeKeyId = explicit;
      } else {
        if (activeKeys.length !== 1) {
          throw new Error(`KMS state ring ${ringId} must have exactly one active key`);
        }
        ring.activeKeyId = activeKeys[0].keyId;
      }
      if (activeKeys.length !== 1 || activeKeys[0].keyId !== ring.activeKeyId) {
        throw new Error(`KMS state ring ${ringId} has inconsistent active key metadata`);
      }
      ring.nextVersion =
        Math.max(...Array.from(ring.keys.values()).map((key) => key.version)) + 1;
    }
    // Pointers for rings that do not exist are a corruption signal.
    for (const orgId of orgActiveKeyIds.keys()) {
      if (!this.rings.has(orgId)) {
        throw new Error(`KMS state active pointer references missing ring ${orgId}`);
      }
    }
  }

  private persist(): void {
    const versions = Array.from(this.rings.values())
      .flatMap((ring) => Array.from(ring.keys.values()))
      .sort((a, b) => a.keyId.localeCompare(b.keyId))
      .map((key) => ({
        keyId: key.keyId,
        createdAt: key.createdAt,
        status: key.status,
        wrapped: key.wrapped,
      }));
    const activeKeyId = this.rings.get(GLOBAL_RING_ID)?.activeKeyId;
    const orgActiveKeyIds: Record<string, string> = {};
    for (const [ringId, ring] of this.rings) {
      if (ringId !== GLOBAL_RING_ID) orgActiveKeyIds[ringId] = ring.activeKeyId;
    }
    const payload: FileState = {
      version: 2,
      activeKeyId,
      orgActiveKeyIds,
      versions,
    };
    const tempPath = `${this.statePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      mkdirSync(path.dirname(this.statePath), { recursive: true });
      const fd = openSync(tempPath, "w", 0o600);
      try {
        writeFileSync(fd, JSON.stringify(payload, null, 2));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tempPath, this.statePath);
      this.writeMarker();
    } catch (err) {
      try {
        unlinkSync(tempPath);
      } catch {
        // The temp file may not exist; preserve the original write failure.
      }
      throw new Error(`Unable to persist KMS state: ${(err as Error).message}`);
    }
  }

  async getKey(keyId: string): Promise<StoredKeyVersion | null> {
    const ringId = ringIdOfKeyId(keyId);
    if (!ringId) return null;
    return this.rings.get(ringId)?.keys.get(keyId) ?? null;
  }

  async getActiveKey(ringId: string): Promise<StoredKeyVersion | null> {
    const ring = this.rings.get(ringId);
    if (!ring) return null;
    const active = ring.keys.get(ring.activeKeyId);
    if (!active || active.status !== "active") {
      throw new Error(`KMS state ring ${ringId} is missing its active key`);
    }
    return active;
  }

  async getOrCreateActiveKey(
    ringId: string,
    createKey: (version: number) => StoredKeyVersion,
  ): Promise<StoredKeyVersion> {
    const existing = await this.getActiveKey(ringId);
    if (existing) return existing;
    if (this.rings.has(ringId)) {
      // Another same-process caller may have completed its creation while
      // this call was awaiting its first read. Return that key; only a truly
      // ring-without-active state is corrupt.
      const raced = await this.getActiveKey(ringId);
      if (raced) return raced;
      throw new Error(`KMS state ring ${ringId} is missing its active key`);
    }
    const created = createKey(1);
    validateKeyForRing(created, ringId, 1);
    const ring: FileRing = {
      activeKeyId: created.keyId,
      nextVersion: 2,
      keys: new Map([[created.keyId, created]]),
    };
    this.rings.set(ringId, ring);
    try {
      this.persist();
    } catch (err) {
      this.rings.delete(ringId);
      throw err;
    }
    return created;
  }

  async rotateRing(
    ringId: string,
    createKey: (version: number) => StoredKeyVersion,
  ): Promise<StoredKeyVersion> {
    let ring = this.rings.get(ringId);
    let createdRing = false;
    if (!ring) {
      const v1 = createKey(1);
      validateKeyForRing(v1, ringId, 1);
      ring = {
        activeKeyId: v1.keyId,
        nextVersion: 2,
        keys: new Map([[v1.keyId, v1]]),
      };
      this.rings.set(ringId, ring);
      createdRing = true;
    }
    const previousActiveId = ring.activeKeyId;
    const previousActive = ring.keys.get(previousActiveId);
    if (!previousActive || previousActive.status !== "active") {
      if (createdRing) this.rings.delete(ringId);
      throw new Error(`KMS state ring ${ringId} is missing its active key`);
    }
    const nextVersion = Math.max(...Array.from(ring.keys.values()).map((key) => key.version)) + 1;
    const next = createKey(nextVersion);
    validateKeyForRing(next, ringId, nextVersion);

    const previousStatus = previousActive.status;
    previousActive.status = "decrypt-only";
    ring.keys.set(next.keyId, next);
    ring.activeKeyId = next.keyId;
    ring.nextVersion = nextVersion + 1;
    try {
      this.persist();
    } catch (err) {
      previousActive.status = previousStatus;
      ring.keys.delete(next.keyId);
      ring.activeKeyId = previousActiveId;
      ring.nextVersion = nextVersion;
      if (createdRing) this.rings.delete(ringId);
      throw err;
    }
    return next;
  }

  async listKeys(ringId: string): Promise<StoredKeyVersion[]> {
    const ring = this.rings.get(ringId);
    if (!ring) return [];
    return Array.from(ring.keys.values()).sort((a, b) => a.version - b.version);
  }

  async listAllKeys(): Promise<StoredKeyVersion[]> {
    return Array.from(this.rings.values()).flatMap((ring) =>
      Array.from(ring.keys.values()),
    );
  }

  /** Snapshot for a one-time import into the shared PostgreSQL store. */
  exportStoredState(): {
    versions: StoredKeyVersion[];
    activeByRing: Record<string, string>;
  } {
    const versions = Array.from(this.rings.values()).flatMap((ring) =>
      Array.from(ring.keys.values()).map((key) => ({
        ...key,
        wrapped: { ...key.wrapped },
      })),
    );
    const activeByRing: Record<string, string> = {};
    for (const [ringId, ring] of this.rings) {
      activeByRing[ringId] = ring.activeKeyId;
    }
    return { versions, activeByRing };
  }
}
