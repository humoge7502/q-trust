import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  buildPurl,
  discoverDependencies,
  sanitizeManifestFilename,
} from "../src/services/dependency-discovery.js";

describe("Dependency Discovery Engine (Stage 1)", () => {
  it("parses package.json and package-lock.json with direct vs transitive resolution and PQC classification", () => {
    const pkgJson = JSON.stringify({
      name: "payments-api",
      dependencies: {
        jsonwebtoken: "^9.0.2",
        "@noble/post-quantum": "^0.8.0",
        fastify: "^5.12.1",
      },
    });
    const pkgLock = JSON.stringify({
      name: "payments-api",
      lockfileVersion: 3,
      packages: {
        "": {
          dependencies: {
            jsonwebtoken: "^9.0.2",
            "@noble/post-quantum": "^0.8.0",
            fastify: "^5.12.1",
          },
        },
        "node_modules/jsonwebtoken": { version: "9.0.2" },
        "node_modules/@noble/post-quantum": { version: "0.8.0" },
        "node_modules/fastify": { version: "5.12.1" },
        "node_modules/jsonwebtoken/node_modules/elliptic": { version: "6.5.7" },
      },
    });

    const res = discoverDependencies({
      projectName: "payments-api",
      files: [
        { filename: "package.json", content: pkgJson },
        { filename: "package-lock.json", content: pkgLock },
      ],
    });

    expect(res.scanType).toBe("dependencies");
    expect(res.detector.inference.ran).toBe(false);
    expect(res.detector.model).toBeNull();
    expect(res.cbomDigest).toMatch(/^0x[0-9a-f]{64}$/);
    expect(res.cbom.bomFormat).toBe("CycloneDX");
    expect(res.cbom.specVersion).toBe("1.6");

    const elliptic = res.cryptoDependencies.find((d) => d.name === "elliptic");
    expect(elliptic).toBeDefined();
    expect(elliptic?.direct).toBe(false);
    expect(elliptic?.quantumStatus).toBe("quantum-vulnerable");
    expect(elliptic?.criticality).toBe("Critical");

    const noblePqc = res.cryptoDependencies.find((d) => d.name === "@noble/post-quantum");
    expect(noblePqc).toBeDefined();
    expect(noblePqc?.quantumStatus).toBe("quantum-safe");
    expect(noblePqc?.purl).toContain("pkg:npm/%40noble/post-quantum@");

    expect(res.summary.quantumVulnerableCount).toBeGreaterThanOrEqual(2);
    expect(res.summary.quantumSafeCount).toBeGreaterThanOrEqual(1);
    expect(res.summary.transitiveDependencies).toBeGreaterThanOrEqual(1);
  });

  it("parses Python requirements.txt and pyproject.toml", () => {
    const reqs = [
      "# Core dependencies",
      "cryptography==43.0.1",
      "pycryptodome>=3.20.0",
      "fastapi==0.115.0",
    ].join("\n");

    const pyproject = `
[project]
name = "billing-worker"
dependencies = [
  "argon2-cffi>=23.1.0",
  "httpx>=0.27.0",
]
`;

    const res = discoverDependencies({
      files: [
        { filename: "requirements.txt", content: reqs },
        { filename: "pyproject.toml", content: pyproject },
      ],
    });

    expect(res.summary.filesProcessed).toBe(2);
    expect(res.summary.byEcosystem.pypi).toBe(5);
    expect(res.cryptoDependencies.map((d) => d.name)).toEqual(
      expect.arrayContaining(["cryptography", "pycryptodome", "argon2-cffi"]),
    );
    const argon = res.cryptoDependencies.find((d) => d.name === "argon2-cffi");
    expect(argon?.quantumStatus).toBe("symmetric-safe");
  });

  it("parses Rust Cargo.toml, Go go.mod (direct vs indirect), and Maven pom.xml", () => {
    const cargo = `
[dependencies]
ring = "0.17.8"
pqcrypto-kyber = { version = "0.8.1" }
serde = "1.0"
`;
    const goMod = `
module example.com/gateway

go 1.23

require (
  github.com/cloudflare/circl v1.4.0
  golang.org/x/crypto v0.27.0 // indirect
)
`;
    const pom = `
<project>
  <dependencies>
    <dependency>
      <groupId>org.bouncycastle</groupId>
      <artifactId>bcprov-jdk18on</artifactId>
      <version>1.78.1</version>
    </dependency>
  </dependencies>
</project>
`;

    const res = discoverDependencies({
      files: [
        { filename: "Cargo.toml", content: cargo },
        { filename: "go.mod", content: goMod },
        { filename: "pom.xml", content: pom },
      ],
    });

    expect(res.summary.byEcosystem.cargo).toBe(3);
    expect(res.summary.byEcosystem.golang).toBe(2);
    expect(res.summary.byEcosystem.maven).toBe(1);

    const xCrypto = res.dependencies.find((d) => d.name === "golang.org/x/crypto");
    expect(xCrypto?.direct).toBe(false);
    expect(xCrypto?.quantumStatus).toBe("quantum-vulnerable");

    const circl = res.dependencies.find((d) => d.name === "github.com/cloudflare/circl");
    expect(circl?.direct).toBe(true);
    expect(circl?.quantumStatus).toBe("hybrid-capable");

    const bc = res.dependencies.find((d) => d.name === "org.bouncycastle:bcprov-jdk18on");
    expect(bc?.purl).toBe("pkg:maven/org.bouncycastle/bcprov-jdk18on@1.78.1");
    expect(bc?.quantumStatus).toBe("hybrid-capable");
  });

  it("rejects path traversal filenames and gracefully reports unsupported/malformed manifests", () => {
    expect(() => sanitizeManifestFilename("../../etc/passwd")).toThrow(/traversal/i);
    expect(() => sanitizeManifestFilename("bad\x00file.json")).toThrow(/Invalid manifest/i);
    expect(buildPurl("npm", "@scope/pkg", "1.2.3")).toBe("pkg:npm/%40scope/pkg@1.2.3");

    const res = discoverDependencies({
      files: [
        { filename: "package.json", content: "{not-json" },
        { filename: "README.md", content: "# ignore me" },
      ],
    });
    expect(res.summary.parseWarnings).toContain("package.json: invalid JSON");
    expect(res.summary.filesUnsupported).toContain("README.md");
  });
});

describe("Dependency Discovery HTTP Routes", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: "test",
      QTRUST_SERVERLESS: "1",
      QTRUST_API_KEYS: "",
      QTRUST_RATE_LIMIT_MAX: "0",
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("serves GET /v1/scan/dependencies/ecosystems and POST /v1/scan/dependencies", async () => {
    const { buildServer } = await import("../src/server.js");
    const app = await buildServer();

    const ecoRes = await app.inject({
      method: "GET",
      url: "/v1/scan/dependencies/ecosystems",
    });
    expect(ecoRes.statusCode).toBe(200);
    const ecoBody = ecoRes.json();
    expect(ecoBody.ecosystems.length).toBeGreaterThanOrEqual(7);

    const scanRes = await app.inject({
      method: "POST",
      url: "/v1/scan/dependencies",
      payload: {
        projectName: "demo-service",
        files: [
          {
            filename: "package.json",
            content: JSON.stringify({
              dependencies: { "node-forge": "1.3.1", "@noble/post-quantum": "0.8.0" },
            }),
          },
        ],
      },
    });
    expect(scanRes.statusCode).toBe(200);
    const body = scanRes.json();
    expect(body.target).toBe("demo-service");
    expect(body.summary.cryptographicDependencies).toBe(2);
    expect(body.summary.quantumVulnerableCount).toBe(1);
    expect(body.summary.quantumSafeCount).toBe(1);

    const badRes = await app.inject({
      method: "POST",
      url: "/v1/scan/dependencies",
      payload: {
        files: [{ filename: "../secret.json", content: "{}" }],
      },
    });
    expect(badRes.statusCode).toBe(400);

    await app.close();
  });
});
