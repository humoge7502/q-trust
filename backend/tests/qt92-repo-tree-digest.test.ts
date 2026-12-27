import { describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import {
  computeRepoTreeDigest,
  listRepoTreeFiles,
  RepoArchiveError,
} from "../src/services/repo-tree-digest.js";
import { assertScannerServiceUrl, RepoScanError } from "../src/services/repo-scan.js";

function tarHeader(
  name: string,
  size: number,
  mtime: number,
  uid: number,
  type: string,
): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write("000644 \0", 100, 8, "ascii");
  header.write(uid.toString(8).padStart(7, "0") + "\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(size.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  header.write(mtime.toString(8).padStart(11, "0") + "\0", 136, 12, "ascii");
  header.write("        ", 148, 8, "ascii");
  header.write(type, 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += header[i]!;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}

interface FakeFile {
  name: string;
  content: string;
  mtime?: number;
  uid?: number;
  type?: string;
}

function makeTar(files: FakeFile[]): Buffer {
  const parts: Buffer[] = [];
  for (const f of files) {
    const data = Buffer.from(f.content, "utf8");
    parts.push(tarHeader(f.name, data.length, f.mtime ?? 0, f.uid ?? 0, f.type ?? "0"));
    parts.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

const tree = [
  { name: "repo-sha/src/a.ts", content: "export const a = 1;\n" },
  { name: "repo-sha/README.md", content: "# demo\n" },
];

describe("QT-92 canonical repo tree digest", () => {
  it("ignores archive metadata: mtime, uid/gid and entry order", () => {
    const base = gzipSync(makeTar(tree));
    const metadataChanged = gzipSync(
      makeTar(
        [...tree].reverse().map((f, i) => ({
          ...f,
          mtime: 1_700_000_000 + i * 100,
          uid: 1000 + i,
        })),
      ),
    );
    expect(computeRepoTreeDigest(base)).toBe(computeRepoTreeDigest(metadataChanged));
  });

  it("changes when file content changes", () => {
    const a = gzipSync(makeTar(tree));
    const b = gzipSync(
      makeTar([{ ...tree[0]!, content: "export const a = 2;\n" }, tree[1]!]),
    );
    expect(computeRepoTreeDigest(a)).not.toBe(computeRepoTreeDigest(b));
  });

  it("changes when a file is renamed", () => {
    const a = gzipSync(makeTar(tree));
    const b = gzipSync(
      makeTar([{ ...tree[0]!, name: "repo-sha/src/b.ts" }, tree[1]!]),
    );
    expect(computeRepoTreeDigest(a)).not.toBe(computeRepoTreeDigest(b));
  });

  it("lists regular files only and sorts them by path", () => {
    const archive = gzipSync(
      makeTar([
        tree[0]!,
        { name: "repo-sha/src/", content: "", type: "5" },
        tree[1]!,
      ]),
    );
    expect(listRepoTreeFiles(archive).map((f) => f.path)).toEqual([
      "repo-sha/README.md",
      "repo-sha/src/a.ts",
    ]);
  });

  it("rejects a non-gzip archive", () => {
    expect(() => computeRepoTreeDigest(Buffer.from("not gzip"))).toThrow(RepoArchiveError);
  });
});

describe("QT-92 scanner transport validation", () => {
  it("rejects http scanner URLs in production", () => {
    expect(() => assertScannerServiceUrl("http://scanner.internal:8080", "production")).toThrow(
      RepoScanError,
    );
  });

  it("accepts https in production and http in local development", () => {
    expect(assertScannerServiceUrl("https://scanner.example", "production").protocol).toBe("https:");
    expect(assertScannerServiceUrl("http://localhost:8080", "development").protocol).toBe("http:");
  });

  it("rejects an invalid URL or an unsupported scheme", () => {
    expect(() => assertScannerServiceUrl("not a url", "production")).toThrow(RepoScanError);
    expect(() => assertScannerServiceUrl("ftp://scanner.example", "development")).toThrow(
      RepoScanError,
    );
  });
});
