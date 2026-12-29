import { describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import {
  computeRepoTreeDigest,
  listRepoTreeEntries,
  listRepoTreeFiles,
  RepoArchiveError,
} from "../src/services/repo-tree-digest.js";
import { assertScannerServiceUrl, RepoScanError } from "../src/services/repo-scan.js";

function tarHeader(
  name: string,
  size: number,
  options: {
    mtime?: number;
    uid?: number;
    type?: string;
    mode?: number;
    linkname?: string;
  } = {},
): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write((options.mode ?? 0o644).toString(8).padStart(6, "0") + " \0", 100, 8, "ascii");
  header.write((options.uid ?? 0).toString(8).padStart(7, "0") + "\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(size.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  header.write((options.mtime ?? 0).toString(8).padStart(11, "0") + "\0", 136, 12, "ascii");
  header.write("        ", 148, 8, "ascii");
  header.write(options.type ?? "0", 156, 1, "ascii");
  if (options.linkname) header.write(options.linkname, 157, 100, "utf8");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += header[i]!;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}

interface FakeFile {
  name: string;
  content?: string | Buffer;
  mtime?: number;
  uid?: number;
  type?: string;
  mode?: number;
  linkname?: string;
}

function makeTar(files: FakeFile[]): Buffer {
  const parts: Buffer[] = [];
  for (const f of files) {
    const data = Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content ?? "", "utf8");
    parts.push(
      tarHeader(f.name, data.length, {
        mtime: f.mtime,
        uid: f.uid,
        type: f.type,
        mode: f.mode,
        linkname: f.linkname,
      }),
    );
    parts.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

function paxPath(path: string): Buffer {
  const body = `path=${path}\n`;
  let length = Buffer.byteLength(body) + 3;
  while (true) {
    const candidate = Buffer.byteLength(`${length} ${body}`);
    if (candidate === length) return Buffer.from(`${length} ${body}`);
    length = candidate;
  }
}

const tree: FakeFile[] = [
  { name: "repo-sha/src/a.ts", content: "export const a = 1;\n" },
  { name: "repo-sha/README.md", content: "# demo\n" },
];

describe("QT-92 canonical repo tree digest", () => {
  it("ignores archive metadata: mtime, uid/gid and entry order", async () => {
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
    expect(await computeRepoTreeDigest(base)).toBe(await computeRepoTreeDigest(metadataChanged));
  });

  it("changes when file content changes", async () => {
    const a = gzipSync(makeTar(tree));
    const b = gzipSync(
      makeTar([{ ...tree[0]!, content: "export const a = 2;\n" }, tree[1]!]),
    );
    expect(await computeRepoTreeDigest(a)).not.toBe(await computeRepoTreeDigest(b));
  });

  it("changes when a file is renamed", async () => {
    const a = gzipSync(makeTar(tree));
    const b = gzipSync(
      makeTar([{ ...tree[0]!, name: "repo-sha/src/b.ts" }, tree[1]!]),
    );
    expect(await computeRepoTreeDigest(a)).not.toBe(await computeRepoTreeDigest(b));
  });

  it("changes when executable permission bits change", async () => {
    const a = gzipSync(makeTar(tree));
    const b = gzipSync(makeTar([{ ...tree[0]!, mode: 0o755 }, tree[1]!]));
    expect(await computeRepoTreeDigest(a)).not.toBe(await computeRepoTreeDigest(b));
  });

  it("lists regular files only and sorts them by path", async () => {
    const archive = gzipSync(
      makeTar([
        tree[0]!,
        { name: "repo-sha/src/", content: "", type: "5" },
        tree[1]!,
      ]),
    );
    expect((await listRepoTreeFiles(archive)).map((f) => f.path)).toEqual([
      "repo-sha/README.md",
      "repo-sha/src/a.ts",
    ]);
  });

  it("includes symlink entries and their targets in the tree identity", async () => {
    const regular = gzipSync(makeTar([tree[1]!]));
    const withLink = gzipSync(
      makeTar([tree[1]!, { name: "repo-sha/link", type: "2", linkname: "README.md" }]),
    );
    const retargeted = gzipSync(
      makeTar([tree[1]!, { name: "repo-sha/link", type: "2", linkname: "src/a.ts" }]),
    );
    expect(await computeRepoTreeDigest(regular)).not.toBe(await computeRepoTreeDigest(withLink));
    expect(await computeRepoTreeDigest(withLink)).not.toBe(await computeRepoTreeDigest(retargeted));
    expect((await listRepoTreeEntries(withLink)).map((e) => e.type)).toContain("symlink");
    expect((await listRepoTreeFiles(withLink)).map((f) => f.path)).toEqual(["repo-sha/README.md"]);
  });

  it("treats the archive top-level directory name as part of the path contract", async () => {
    const a = gzipSync(makeTar(tree));
    const renamedRoot = gzipSync(
      makeTar(tree.map((f) => ({ ...f, name: f.name.replace(/^repo-sha\//, "other-root/") }))),
    );
    // Contract v1 does NOT strip the archive root: a different implicit root
    // folder is a different tree path and therefore a different digest.
    expect(await computeRepoTreeDigest(a)).not.toBe(await computeRepoTreeDigest(renamedRoot));
  });

  it("honours PAX path overrides", async () => {
    const longPath = `repo-sha/${"nested/".repeat(10)}long-name.ts`;
    const pax = paxPath(longPath);
    const data = Buffer.from("export const longName = 1;\n");
    const archive = gzipSync(
      Buffer.concat([
        tarHeader("repo/PaxHeaders/file", pax.length, { type: "x" }),
        pax,
        Buffer.alloc((512 - (pax.length % 512)) % 512),
        tarHeader("repo-short-name", data.length, { type: "0" }),
        data,
        Buffer.alloc((512 - (data.length % 512)) % 512),
        Buffer.alloc(1024),
      ]),
    );
    expect((await listRepoTreeFiles(archive)).map((f) => f.path)).toContain(longPath);
  });

  it("rejects duplicate entries", async () => {
    const archive = gzipSync(
      makeTar([
        { name: "repo-sha/a.txt", content: "first" },
        { name: "repo-sha/a.txt", content: "second" },
      ]),
    );
    await expect(computeRepoTreeDigest(archive)).rejects.toThrow(/duplicate tar entry/);
  });

  it("rejects malformed tar headers and truncated entries", async () => {
    const badChecksum = makeTar(tree);
    // Flip a name byte without recomputing the header checksum.
    badChecksum[0] = 0x58;
    await expect(computeRepoTreeDigest(gzipSync(badChecksum))).rejects.toThrow(/checksum/);

    const header = tarHeader("repo-sha/truncated.bin", 4096);
    const truncated = gzipSync(Buffer.concat([header, Buffer.from("short")]));
    await expect(computeRepoTreeDigest(truncated)).rejects.toThrow(/truncated/);
  });

  it("rejects an archive that expands beyond the byte budget", async () => {
    const archive = gzipSync(makeTar([{ name: "repo-sha/zeros.bin", content: Buffer.alloc(4096) }]));
    await expect(
      computeRepoTreeDigest(archive, { maxExpandedBytes: 1024 }),
    ).rejects.toThrow(/budget/);
  });

  it("rejects a declared entry larger than the default expanded budget without reading it", async () => {
    // A tiny compressed archive whose header claims a 100 MiB file must fail
    // on the budget check before any of that data is consumed.
    const header = tarHeader("repo-sha/huge.bin", 100 * 1024 * 1024);
    const archive = gzipSync(Buffer.concat([header, Buffer.alloc(1024)]));
    await expect(computeRepoTreeDigest(archive)).rejects.toThrow(/budget/);
  });

  it("rejects an archive with too many files", async () => {
    const archive = gzipSync(
      makeTar([
        { name: "repo-sha/a.txt", content: "a" },
        { name: "repo-sha/b.txt", content: "b" },
        { name: "repo-sha/c.txt", content: "c" },
      ]),
    );
    await expect(computeRepoTreeDigest(archive, { maxFiles: 2 })).rejects.toThrow(/too many files/);
  });

  it("rejects a non-gzip archive", async () => {
    await expect(computeRepoTreeDigest(Buffer.from("not gzip"))).rejects.toThrow(RepoArchiveError);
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
