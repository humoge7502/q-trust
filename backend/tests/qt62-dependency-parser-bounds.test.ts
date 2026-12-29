import { describe, expect, it } from "vitest";
import {
  discoverDependencies,
  MAX_DEPENDENCY_BUNDLE_BYTES,
  MAX_DEPENDENCY_FILES,
  MAX_SINGLE_MANIFEST_BYTES,
} from "../src/services/dependency-discovery.js";

describe("QT-62 bounded dependency parsers", () => {
  it("enforces file-count, per-file and bundle byte limits in the service", () => {
    const tooMany = Array.from({ length: MAX_DEPENDENCY_FILES + 1 }, () => ({
      filename: "package.json",
      content: "{}",
    }));
    expect(() => discoverDependencies({ files: tooMany })).toThrow(/At most 25 manifest files/);

    expect(() =>
      discoverDependencies({
        files: [{ filename: "package.json", content: " ".repeat(MAX_SINGLE_MANIFEST_BYTES + 1) }],
      }),
    ).toThrow(/exceeds 1048576 byte limit/);

    const bundleFiles = Array.from({ length: 3 }, (_, i) => ({
      filename: `package-${i}.json`,
      content: "a".repeat(800_000),
    }));
    expect(3 * 800_000).toBeGreaterThan(MAX_DEPENDENCY_BUNDLE_BYTES);
    expect(() => discoverDependencies({ files: bundleFiles })).toThrow(
      /Total manifest payload exceeds 2097152 byte limit/,
    );
  });

  it("still parses normal Maven POM dependencies and scopes", () => {
    const pom = `<project>
  <dependencies>
    <dependency>
      <groupId>org.example</groupId>
      <artifactId>crypto-lib</artifactId>
      <version>1.2.3</version>
    </dependency>
    <dependency>
      <groupId>org.example</groupId>
      <artifactId>test-lib</artifactId>
      <version>2.0.0</version>
      <scope>test</scope>
    </dependency>
  </dependencies>
</project>`;
    const result = discoverDependencies({ files: [{ filename: "pom.xml", content: pom }] });
    const deps = result.dependencies.map((d) => `${d.name}@${d.version}:${d.scope}`);
    expect(deps).toContain("org.example:crypto-lib@1.2.3:runtime");
    expect(deps).toContain("org.example:test-lib@2.0.0:dev");
  });

  it("still parses normal Gemfile and Gemfile.lock dependencies", () => {
    const gemfile = `source "https://rubygems.org"\n\ngem "rack", "~> 3.0"\ngem 'rails'\n`;
    const gemResult = discoverDependencies({
      files: [{ filename: "Gemfile", content: gemfile }],
    });
    expect(gemResult.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "rack", version: "~> 3.0", direct: true }),
        expect.objectContaining({ name: "rails", version: "unspecified", direct: true }),
      ]),
    );

    const lock = `GEM
  remote: https://rubygems.org
  specs:
    rack (3.0.8)
    rails (7.1.0)
      rack (>= 2.0)

PLATFORMS
  ruby
`;
    const lockResult = discoverDependencies({
      files: [{ filename: "Gemfile.lock", content: lock }],
    });
    expect(lockResult.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "rack", version: "3.0.8", direct: false }),
        expect.objectContaining({ name: "rails", version: "7.1.0", direct: false }),
      ]),
    );
  });

  it("returns fast for a large malformed Maven document", () => {
    const content = "<dependency>".repeat(Math.floor(MAX_SINGLE_MANIFEST_BYTES / 12));
    expect(Buffer.byteLength(content, "utf8")).toBeLessThanOrEqual(MAX_SINGLE_MANIFEST_BYTES);
    const started = performance.now();
    const result = discoverDependencies({ files: [{ filename: "pom.xml", content }] });
    const elapsed = performance.now() - started;
    expect(result.dependencies).toEqual([]);
    expect(elapsed).toBeLessThan(1000);
  });

  it("handles malformed/truncated manifest shapes without throwing or pathological scanning", () => {
    const inputs = [
      { filename: "pom.xml", content: "<dependency><groupId>" + "a".repeat(400_000) },
      {
        filename: "Gemfile",
        content: "gem " + " ".repeat(200_000) + "x\n",
      },
      {
        filename: "Gemfile.lock",
        content: "specs:\n    " + "a".repeat(300_000) + " " + "(".repeat(100),
      },
    ];
    const started = performance.now();
    for (const file of inputs) {
      expect(() => discoverDependencies({ files: [file] })).not.toThrow();
    }
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
