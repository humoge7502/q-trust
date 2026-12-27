/**
 * QT-92: reproducible evidence digest for a repository archive.
 *
 * The manifest's evidence_digest used to be SHA-256 of the downloaded .tar.gz
 * bytes. Those bytes carry archive metadata (gzip mtime/OS byte, tar entry
 * mtime, uid/gid, ordering), so the same extracted tree could produce a
 * different digest for a re-packed archive. This module hashes the CONTENT of
 * the extracted tree instead: for every regular file, its normalized path,
 * byte size and SHA-256 of its bytes, sorted by path, then hashed together.
 *
 * It reads the tar directly from the gzip stream (no npm tar dependency): the
 * ustar headers are walked in memory, pax extended headers are honoured for
 * long paths, and metadata fields are never included in the digest.
 */
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";

export class RepoArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepoArchiveError";
  }
}

function cString(buf: Buffer, start: number, length: number): string {
  const slice = buf.subarray(start, start + length);
  const zero = slice.indexOf(0);
  return (zero === -1 ? slice : slice.subarray(0, zero)).toString("utf8");
}

function octal(buf: Buffer, start: number, length: number): number {
  const text = cString(buf, start, length).trim();
  if (!text) return 0;
  const value = parseInt(text, 8);
  if (!Number.isFinite(value) || value < 0) {
    throw new RepoArchiveError("invalid tar entry size");
  }
  return value;
}

/** Parse pax extended-header records (`<len> <key>=<value>\\n`). */
function parsePax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < data.length) {
    const space = data.indexOf(0x20, i);
    if (space === -1) break;
    const len = Number(data.subarray(i, space).toString("ascii"));
    if (!Number.isInteger(len) || len <= 0 || i + len > data.length) break;
    const record = data.subarray(space + 1, i + len - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return out;
}

function normalizePath(raw: string): string {
  let p = raw.replace(/\\/g, "/");
  while (p.startsWith("./")) p = p.slice(2);
  while (p.startsWith("/")) p = p.slice(1);
  return p;
}

export interface RepoTreeFile {
  path: string;
  size: number;
  sha256: string;
}

/** List regular files from a gzipped tar archive (metadata not included). */
export function listRepoTreeFiles(archive: Buffer): RepoTreeFile[] {
  let tar: Buffer;
  try {
    tar = gunzipSync(archive);
  } catch {
    throw new RepoArchiveError("repository archive is not valid gzip");
  }

  const files: RepoTreeFile[] = [];
  let offset = 0;
  let overridePath: string | null = null;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const name = cString(header, 0, 100);
    const prefix = cString(header, 345, 155);
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156]);
    const fullName = prefix ? `${prefix}/${name}` : name;

    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new RepoArchiveError("truncated tar entry");
    const data = tar.subarray(dataStart, dataEnd);

    if (type === "x") {
      const records = parsePax(data);
      if (records.path) overridePath = records.path;
    } else if (type === "L") {
      overridePath = cString(data, 0, data.length);
    } else if (type === "0" || type === "\0") {
      files.push({
        path: normalizePath(overridePath ?? fullName),
        size,
        sha256: createHash("sha256").update(data).digest("hex"),
      });
      overridePath = null;
    } else if (type !== "g") {
      // Directory, symlink, hard link: not file content, not part of the digest.
      overridePath = null;
    }

    offset = dataStart + Math.ceil(size / 512) * 512;
  }

  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return files;
}

/**
 * QT-92: canonical digest of the extracted tree. Identical file contents and
 * paths give the same digest regardless of gzip mtime, tar entry mtimes,
 * uid/gid, or entry order.
 */
export function computeRepoTreeDigest(archive: Buffer): string {
  const canonical = listRepoTreeFiles(archive)
    .map((f) => `${f.path}\0${f.size}\0${f.sha256}\n`)
    .join("");
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}
