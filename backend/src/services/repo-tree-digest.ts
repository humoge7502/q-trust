/**
 * QT-92: reproducible evidence digest for a repository archive.
 *
 * The manifest's evidence_digest used to be SHA-256 of the downloaded .tar.gz
 * bytes. Those bytes carry archive metadata (gzip mtime/OS byte, tar entry
 * mtime, uid/gid, ordering), so the same extracted tree could produce a
 * different digest for a re-packed archive.
 *
 * Digest contract v1 ("qtrust-repo-tree-v1"):
 * - The digest covers every non-metadata tar entry in the archive: regular
 *   files, directories, symlinks and hard links, sorted by normalized path.
 * - Included per entry: type, normalized path, permission bits (mode & 07777),
 *   and for regular files the byte size plus SHA-256 of the file content. A
 *   change to an executable bit, a symlink target, a hard-link target, or a
 *   directory's presence/mode changes the digest.
 * - Excluded: archive container metadata (gzip mtime/name/OS), tar header
 *   order, uid/gid, uname/gname, mtime/atime/ctime, PAX headers, and sparse /
 *   extended attribute data. Entry order is normalized by sorting.
 * - The archive's top-level directory name is part of every path and is NOT
 *   stripped: two archives whose implicit root folder differs produce
 *   different digests. This is a full tree-content identity, not just a
 *   "call it anything" content hash.
 *
 * Parsing is streaming and bounded: the gzip stream is decompressed chunk by
 * chunk (no gunzipSync / no whole-archive decompression in memory), an
 * expanded-byte budget and file/entry count budgets are enforced, and
 * malformed headers (bad checksum, invalid numeric fields, truncated data,
 * unsupported entry types), duplicate paths and paths that escape the archive
 * root are rejected.
 */
import { createHash } from "node:crypto";
import { createGunzip } from "node:zlib";

export class RepoArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepoArchiveError";
  }
}

const DEFAULT_MAX_EXPANDED_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_FILES = 20_000;
const DEFAULT_MAX_ENTRIES = 50_000;
const MAX_PAX_BYTES = 256 * 1024;
const MAX_PATH_BYTES = 4_096;
const DIGEST_DOMAIN = "qtrust-repo-tree-v1";

export interface RepoTreeLimits {
  /** Maximum expanded (decompressed) tar bytes. Default: 64 MiB. */
  maxExpandedBytes?: number;
  /** Maximum regular files. Default: 20,000. */
  maxFiles?: number;
  /** Maximum non-metadata tar entries. Default: 50,000. */
  maxEntries?: number;
}

export type RepoTreeEntryType = "file" | "directory" | "symlink" | "hardlink";

export interface RepoTreeEntry {
  path: string;
  type: RepoTreeEntryType;
  mode: number;
  size: number;
  sha256?: string;
  linkTarget?: string;
}

export interface RepoTreeFile {
  path: string;
  size: number;
  sha256: string;
  mode: number;
}

function cString(buf: Buffer, start: number, length: number): string {
  const slice = buf.subarray(start, start + length);
  const zero = slice.indexOf(0);
  return (zero === -1 ? slice : slice.subarray(0, zero)).toString("utf8");
}

/**
 * Parse a tar numeric field (octal, or GNU base-256 when the high bit is set).
 * Rejects non-octal text, negative values and values above the safe integer
 * range instead of letting parseInt() silently accept garbage.
 */
function parseNumeric(buf: Buffer, start: number, length: number, field: string): number {
  const first = buf[start] ?? 0;
  if ((first & 0x80) !== 0) {
    if ((first & 0x40) !== 0) throw new RepoArchiveError(`invalid tar ${field}`);
    let value = first & 0x3f;
    for (let i = 1; i < length; i += 1) {
      value = value * 256 + (buf[start + i] ?? 0);
      if (!Number.isSafeInteger(value)) throw new RepoArchiveError(`invalid tar ${field}`);
    }
    return value;
  }
  const text = cString(buf, start, length).trim();
  if (!/^[0-7]+$/.test(text)) throw new RepoArchiveError(`invalid tar ${field}`);
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value)) throw new RepoArchiveError(`invalid tar ${field}`);
  return value;
}

function parseDecimal(value: string, field: string): number {
  if (!/^[0-9]+$/.test(value)) throw new RepoArchiveError(`invalid ${field}`);
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new RepoArchiveError(`invalid ${field}`);
  return number;
}

/** Validate a ustar header's magic and checksum before trusting any field. */
function validateTarHeader(header: Buffer): void {
  if (header.subarray(257, 262).toString("ascii") !== "ustar") {
    throw new RepoArchiveError("invalid tar header magic");
  }
  const stored = parseNumeric(header, 148, 8, "checksum");
  let sum = 0;
  for (let i = 0; i < 512; i += 1) {
    sum += i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0);
  }
  if (stored !== sum) throw new RepoArchiveError("invalid tar header checksum");
}

/** Parse pax extended-header records (`<len> <key>=<value>\\n`) strictly. */
function parsePax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < data.length) {
    const space = data.indexOf(0x20, i);
    if (space === -1) throw new RepoArchiveError("malformed pax header");
    const lenText = data.subarray(i, space).toString("ascii");
    if (!/^[0-9]+$/.test(lenText)) throw new RepoArchiveError("malformed pax header");
    const len = Number(lenText);
    if (
      !Number.isSafeInteger(len) ||
      len < space - i + 2 ||
      i + len > data.length ||
      data[i + len - 1] !== 0x0a
    ) {
      throw new RepoArchiveError("malformed pax header");
    }
    const record = data.subarray(space + 1, i + len - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq <= 0) throw new RepoArchiveError("malformed pax header");
    out[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return out;
}

function normalizeTarPath(raw: string, isDirectory: boolean): string {
  if (!raw || raw.includes("\0")) throw new RepoArchiveError("invalid tar entry path");
  let p = raw;
  if (isDirectory) p = p.replace(/\/+$/, "");
  while (p.startsWith("./")) p = p.slice(2);
  if (p.startsWith("/")) throw new RepoArchiveError("tar entry path must be relative");

  const segments: string[] = [];
  for (const segment of p.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") throw new RepoArchiveError("tar entry escapes the archive root");
    segments.push(segment);
  }
  if (segments.length === 0) throw new RepoArchiveError("invalid tar entry path");
  const normalized = segments.join("/");
  if (Buffer.byteLength(normalized, "utf8") > MAX_PATH_BYTES) {
    throw new RepoArchiveError("tar entry path is too long");
  }
  return normalized;
}

function paddingFor(size: number): number {
  return (512 - (size % 512)) % 512;
}

/**
 * Yield decompressed tar bytes without buffering the whole archive. The
 * expanded-byte budget is checked against every chunk produced by zlib, so a
 * highly compressible archive cannot expand without bound.
 */
async function* decompressedChunks(
  archive: Buffer,
  maxExpandedBytes: number,
): AsyncGenerator<Buffer> {
  const gunzip = createGunzip();
  let total = 0;
  try {
    gunzip.end(archive);
    for await (const raw of gunzip) {
      const chunk: Buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      total += chunk.length;
      if (total > maxExpandedBytes) {
        throw new RepoArchiveError("repository archive expands beyond the allowed budget");
      }
      if (chunk.length > 0) yield chunk;
    }
  } catch (err) {
    if (err instanceof RepoArchiveError) throw err;
    throw new RepoArchiveError("repository archive is not valid gzip");
  } finally {
    gunzip.destroy();
  }
}

/** Pull-based byte reader over a chunked stream with bounded allocations. */
class TarByteReader {
  private readonly iterator: AsyncIterator<Buffer>;
  private chunk: Buffer = Buffer.alloc(0);
  private position = 0;
  private done = false;

  constructor(source: AsyncIterable<Buffer>) {
    this.iterator = source[Symbol.asyncIterator]();
  }

  private async refill(): Promise<boolean> {
    while (this.position >= this.chunk.length) {
      if (this.done) return false;
      let result: IteratorResult<Buffer>;
      try {
        result = await this.iterator.next();
      } catch (err) {
        if (err instanceof RepoArchiveError) throw err;
        throw new RepoArchiveError("repository archive is not valid gzip");
      }
      if (result.done) {
        this.done = true;
        return false;
      }
      this.chunk = result.value;
      this.position = 0;
    }
    return true;
  }

  async readExact(length: number, eofAllowed = false): Promise<Buffer | null> {
    const parts: Buffer[] = [];
    let remaining = length;
    while (remaining > 0) {
      if (!(await this.refill())) {
        if (eofAllowed && remaining === length) return null;
        throw new RepoArchiveError("tar archive is truncated");
      }
      const take = Math.min(remaining, this.chunk.length - this.position);
      parts.push(this.chunk.subarray(this.position, this.position + take));
      this.position += take;
      remaining -= take;
    }
    return parts.length === 1 ? parts[0]! : Buffer.concat(parts, length);
  }

  async consume(length: number, onChunk: (chunk: Buffer) => void): Promise<void> {
    let remaining = length;
    while (remaining > 0) {
      if (!(await this.refill())) throw new RepoArchiveError("tar archive is truncated");
      const take = Math.min(remaining, this.chunk.length - this.position);
      onChunk(this.chunk.subarray(this.position, this.position + take));
      this.position += take;
      remaining -= take;
    }
  }

  async skip(length: number): Promise<void> {
    await this.consume(length, () => {});
  }

  /** After the end-of-archive zero block, only zero padding may remain. */
  async drainZeros(): Promise<void> {
    while (await this.refill()) {
      for (let i = this.position; i < this.chunk.length; i += 1) {
        if (this.chunk[i] !== 0) throw new RepoArchiveError("unexpected data after tar end");
      }
      this.position = this.chunk.length;
    }
  }

  async close(): Promise<void> {
    if (this.done) return;
    this.done = true;
    try {
      await this.iterator.return?.();
    } catch {
      // The parse error, if any, is the actionable failure; stream cleanup is best-effort.
    }
  }
}

async function parseTar(
  reader: TarByteReader,
  maxExpandedBytes: number,
  maxFiles: number,
  maxEntries: number,
): Promise<RepoTreeEntry[]> {
  const entries: RepoTreeEntry[] = [];
  const seenPaths = new Set<string>();
  let pendingPax: Record<string, string> = {};
  let pendingLongName: string | undefined;
  let pendingLongLink: string | undefined;
  let fileCount = 0;

  while (true) {
    const header = await reader.readExact(512, true);
    if (header === null) throw new RepoArchiveError("tar archive is truncated");
    if (header.every((value) => value === 0)) {
      await reader.drainZeros();
      break;
    }
    validateTarHeader(header);

    const name = cString(header, 0, 100);
    const prefix = cString(header, 345, 155);
    const type = String.fromCharCode(header[156] ?? 0);
    const headerSize = parseNumeric(header, 124, 12, "size");
    const mode = parseNumeric(header, 100, 8, "mode") & 0o7777;

    if (type === "x" || type === "g") {
      if (headerSize > MAX_PAX_BYTES) throw new RepoArchiveError("pax header is too large");
      const data = await reader.readExact(headerSize);
      if (data === null) throw new RepoArchiveError("tar archive is truncated");
      const records = parsePax(data);
      if (type === "x") pendingPax = { ...pendingPax, ...records };
      await reader.skip(paddingFor(headerSize));
      continue;
    }

    if (type === "L" || type === "K") {
      if (headerSize > MAX_PATH_BYTES + 1) throw new RepoArchiveError("GNU long name is too large");
      const data = await reader.readExact(headerSize);
      if (data === null) throw new RepoArchiveError("tar archive is truncated");
      const value = cString(data, 0, data.length);
      if (!value) throw new RepoArchiveError("empty GNU long name");
      if (value.length > MAX_PATH_BYTES) throw new RepoArchiveError("GNU long name is too large");
      if (type === "L") pendingLongName = value;
      else pendingLongLink = value;
      await reader.skip(paddingFor(headerSize));
      continue;
    }

    let entryType: RepoTreeEntryType;
    if (type === "0" || type === "\0" || type === "7") entryType = "file";
    else if (type === "5") entryType = "directory";
    else if (type === "2") entryType = "symlink";
    else if (type === "1") entryType = "hardlink";
    else throw new RepoArchiveError(`unsupported tar entry type: ${JSON.stringify(type)}`);

    const effectiveSize =
      pendingPax.size !== undefined ? parseDecimal(pendingPax.size, "pax size") : headerSize;
    if (effectiveSize > maxExpandedBytes) {
      throw new RepoArchiveError("tar entry expands beyond the allowed budget");
    }

    const rawPath = pendingPax.path ?? pendingLongName ?? (prefix ? `${prefix}/${name}` : name);
    const path = normalizeTarPath(rawPath, entryType === "directory");
    if (seenPaths.has(path)) throw new RepoArchiveError(`duplicate tar entry: ${path}`);
    seenPaths.add(path);
    if (entries.length >= maxEntries) throw new RepoArchiveError("tar archive contains too many entries");

    let entry: RepoTreeEntry;
    if (entryType === "file") {
      fileCount += 1;
      if (fileCount > maxFiles) throw new RepoArchiveError("tar archive contains too many files");
      const hash = createHash("sha256");
      await reader.consume(effectiveSize, (chunk) => hash.update(chunk));
      entry = { path, type: "file", mode, size: effectiveSize, sha256: hash.digest("hex") };
    } else {
      let linkTarget: string | undefined;
      if (entryType === "symlink" || entryType === "hardlink") {
        linkTarget = pendingPax.linkpath ?? pendingLongLink ?? cString(header, 157, 100);
        if (!linkTarget) throw new RepoArchiveError("tar link entry has no target");
      }
      if (effectiveSize > 0) await reader.skip(effectiveSize);
      entry =
        linkTarget === undefined
          ? { path, type: entryType, mode, size: 0 }
          : { path, type: entryType, mode, size: 0, linkTarget };
    }
    await reader.skip(paddingFor(effectiveSize));
    entries.push(entry);
    pendingPax = {};
    pendingLongName = undefined;
    pendingLongLink = undefined;
  }

  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return entries;
}

function positiveLimit(value: number | undefined, fallback: number, field: string): number {
  const limit = value ?? fallback;
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw new RepoArchiveError(`invalid repository tree ${field} budget`);
  }
  return limit;
}

/** List every tree entry from a gzipped tar archive, bounded and streaming. */
export async function listRepoTreeEntries(
  archive: Buffer,
  limits: RepoTreeLimits = {},
): Promise<RepoTreeEntry[]> {
  const maxExpandedBytes = positiveLimit(
    limits.maxExpandedBytes,
    DEFAULT_MAX_EXPANDED_BYTES,
    "expanded-byte",
  );
  const maxFiles = positiveLimit(limits.maxFiles, DEFAULT_MAX_FILES, "file-count");
  const maxEntries = positiveLimit(limits.maxEntries, DEFAULT_MAX_ENTRIES, "entry-count");

  const reader = new TarByteReader(decompressedChunks(archive, maxExpandedBytes));
  try {
    return await parseTar(reader, maxExpandedBytes, maxFiles, maxEntries);
  } finally {
    await reader.close();
  }
}

/** List regular files from a gzipped tar archive (metadata not included). */
export async function listRepoTreeFiles(
  archive: Buffer,
  limits: RepoTreeLimits = {},
): Promise<RepoTreeFile[]> {
  const entries = await listRepoTreeEntries(archive, limits);
  return entries
    .filter((entry): entry is RepoTreeEntry & { sha256: string } => entry.type === "file")
    .map((entry) => ({
      path: entry.path,
      size: entry.size,
      sha256: entry.sha256,
      mode: entry.mode,
    }));
}

/**
 * QT-92: canonical digest of the extracted tree (contract v1, see the module
 * header). Identical file content/modes/paths/types yield the same digest
 * regardless of gzip mtime, tar entry mtimes, uid/gid, or entry order.
 */
export async function computeRepoTreeDigest(
  archive: Buffer,
  limits: RepoTreeLimits = {},
): Promise<string> {
  const entries = await listRepoTreeEntries(archive, limits);
  const canonical = entries.map((entry) => {
    switch (entry.type) {
      case "file":
        return [entry.type, entry.path, entry.mode, entry.size, entry.sha256];
      case "directory":
        return [entry.type, entry.path, entry.mode];
      case "symlink":
      case "hardlink":
        return [entry.type, entry.path, entry.mode, entry.linkTarget];
    }
  });
  const payload = JSON.stringify({ version: 1, entries: canonical });
  return createHash("sha256").update(`${DIGEST_DOMAIN}\n${payload}`, "utf8").digest("hex");
}
