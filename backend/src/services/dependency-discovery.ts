import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { DependencyEcosystem, QuantumStatus, Criticality } from "./dependency-catalog.js";
import { CRYPTO_CATALOG } from "./dependency-catalog.js";
export type { DependencyEcosystem, QuantumStatus, Criticality } from "./dependency-catalog.js";

/**
 * Stateless multi-ecosystem dependency discovery & cryptographic inventory engine.
 *
 * Parses manifest and lockfile payloads across 7 enterprise ecosystems (npm,
 * PyPI, Cargo, Go, Maven/Gradle, RubyGems, Composer) without spawning Python
 * subprocesses or reading host filesystems. Emits normalized dependencies with
 * standard Package URLs (PURLs), quantum-vulnerability classification,
 * wire-compatible InspectorFinding records, and a CycloneDX 1.6 CBOM view.
 *
 * Scientific integrity: this module is a deterministic manifest parser and
 * cryptographic catalog matcher. No ML model runs here (`inference.ran: false`,
 * `model: null`).
 */

export const MAX_DEPENDENCY_FILES = 25;
export const MAX_DEPENDENCY_BUNDLE_BYTES = 2 * 1024 * 1024; // 2 MiB total
export const MAX_SINGLE_MANIFEST_BYTES = 1 * 1024 * 1024; // 1 MiB per file

export interface ManifestInput {
  filename: string;
  content: string;
}

export interface DiscoveredDependency {
  name: string;
  version: string;
  ecosystem: DependencyEcosystem;
  purl: string;
  manifestFile: string;
  direct: boolean;
  scope: "runtime" | "dev" | "peer" | "optional" | "build" | "unknown";
  isCryptographic: boolean;
  quantumStatus: QuantumStatus;
  criticality: Criticality;
  algorithms: string[];
  recommendedReplacement: string | null;
}

export interface DependencyFinding {
  type: "manifest_dependency";
  asset_type: "library";
  name: string;
  version: string;
  ecosystem: DependencyEcosystem;
  purl: string;
  file: string;
  algorithm: string;
  algorithms: string[];
  quantumStatus: QuantumStatus;
  criticality: Criticality;
  direct: boolean;
  recommendedReplacement: string | null;
  metadata: {
    ecosystem: DependencyEcosystem;
    purl: string;
    direct: boolean;
    scope: string;
    engine_id: "qtrust-dependency-discovery-v1";
  };
}

export interface DependencyDetectorIdentity {
  schema_version: 1;
  engine_id: "qtrust-dependency-discovery-v1";
  engine_type: "manifest_parser";
  inference: {
    ran: false;
    location: "backend";
    method: "deterministic_manifest_parsing";
  };
  model: null;
}

export interface DependencyDiscoverySummary {
  filesProcessed: number;
  filesUnsupported: string[];
  parseWarnings: string[];
  totalDependencies: number;
  directDependencies: number;
  transitiveDependencies: number;
  cryptographicDependencies: number;
  quantumVulnerableCount: number;
  hybridCapableCount: number;
  quantumSafeCount: number;
  symmetricSafeCount: number;
  byEcosystem: Record<string, number>;
}

export interface CycloneDxComponent {
  type: "library";
  name: string;
  version: string;
  purl: string;
  scope: "required" | "optional";
  properties: Array<{ name: string; value: string }>;
}

export interface CycloneDxCbom {
  bomFormat: "CycloneDX";
  specVersion: "1.6";
  serialNumber: string;
  version: 1;
  metadata: {
    timestamp: string;
    tools: Array<{ vendor: string; name: string; version: string }>;
    component?: { type: "application"; name: string };
  };
  components: CycloneDxComponent[];
}

export interface DependencyDiscoveryResult {
  target: string;
  scanType: "dependencies";
  cbomDigest: string;
  summary: DependencyDiscoverySummary;
  dependencies: DiscoveredDependency[];
  cryptoDependencies: DiscoveredDependency[];
  findings: DependencyFinding[];
  cbom: CycloneDxCbom;
  detector: DependencyDetectorIdentity;
  timestamp: string;
}

export const SUPPORTED_MANIFEST_SPECS = [
  { ecosystem: "npm", files: ["package.json", "package-lock.json"], transitiveSupport: true },
  { ecosystem: "pypi", files: ["requirements.txt", "pyproject.toml"], transitiveSupport: false },
  { ecosystem: "cargo", files: ["Cargo.toml", "Cargo.lock"], transitiveSupport: true },
  { ecosystem: "golang", files: ["go.mod"], transitiveSupport: true },
  { ecosystem: "maven", files: ["pom.xml", "build.gradle", "build.gradle.kts"], transitiveSupport: false },
  { ecosystem: "rubygems", files: ["Gemfile", "Gemfile.lock"], transitiveSupport: true },
  { ecosystem: "composer", files: ["composer.json"], transitiveSupport: false },
] as const;

/** Sanitize caller-supplied filenames against traversal and control bytes. */
export function sanitizeManifestFilename(raw: string): string {
  const cleaned = raw.replace(/\\/g, "/").trim();
  const base = path.posix.basename(cleaned);
  if (!base || base === "." || base === ".." || /[\x00-\x1f]/.test(cleaned)) {
    throw new Error(`Invalid manifest filename: ${raw}`);
  }
  if (cleaned.split("/").some((seg) => seg === "..")) {
    throw new Error(`Path traversal is not permitted in manifest filename: ${raw}`);
  }
  return cleaned;
}

/** Build a standard Package URL (PURL) per purl-spec. */
export function buildPurl(ecosystem: DependencyEcosystem, name: string, version: string): string {
  const ver = version && version !== "*" && version !== "unspecified"
    ? `@${encodeURIComponent(version)}`
    : "";

  if (ecosystem === "npm") {
    if (name.startsWith("@") && name.includes("/")) {
      const [scope, pkg] = name.split("/", 2);
      return `pkg:npm/${encodeURIComponent(scope)}/${encodeURIComponent(pkg)}${ver}`;
    }
    return `pkg:npm/${encodeURIComponent(name)}${ver}`;
  }
  if (ecosystem === "maven" && name.includes(":")) {
    const [group, artifact] = name.split(":", 2);
    return `pkg:maven/${encodeURIComponent(group)}/${encodeURIComponent(artifact)}${ver}`;
  }
  if (ecosystem === "composer" && name.includes("/")) {
    const [vendor, pkg] = name.split("/", 2);
    return `pkg:composer/${encodeURIComponent(vendor)}/${encodeURIComponent(pkg)}${ver}`;
  }
  if (ecosystem === "golang") {
    return `pkg:golang/${name}${ver}`;
  }
  return `pkg:${ecosystem}/${encodeURIComponent(name)}${ver}`;
}

function classifyPackage(name: string): {
  isCryptographic: boolean;
  quantumStatus: QuantumStatus;
  criticality: Criticality;
  algorithms: string[];
  recommendedReplacement: string | null;
} {
  const key = name.toLowerCase().trim();
  const exact = CRYPTO_CATALOG[key];
  if (exact) {
    return {
      isCryptographic: true,
      quantumStatus: exact.quantumStatus,
      criticality: exact.criticality,
      algorithms: [...exact.algorithms],
      recommendedReplacement: exact.recommendedReplacement,
    };
  }
  // Handle Go module major-version suffixes like github.com/golang-jwt/jwt/v5
  const goStripped = key.replace(/\/v\d+$/, "");
  if (goStripped !== key && CRYPTO_CATALOG[goStripped]) {
    const match = CRYPTO_CATALOG[goStripped];
    return {
      isCryptographic: true,
      quantumStatus: match.quantumStatus,
      criticality: match.criticality,
      algorithms: [...match.algorithms],
      recommendedReplacement: match.recommendedReplacement,
    };
  }
  return {
    isCryptographic: false,
    quantumStatus: "non-crypto",
    criticality: "Info",
    algorithms: [],
    recommendedReplacement: null,
  };
}

function makeDep(params: {
  name: string;
  version: string;
  ecosystem: DependencyEcosystem;
  manifestFile: string;
  direct: boolean;
  scope: DiscoveredDependency["scope"];
}): DiscoveredDependency {
  const cleanName = params.name.trim();
  const cleanVersion = params.version.trim() || "unspecified";
  const classification = classifyPackage(cleanName);
  return {
    name: cleanName,
    version: cleanVersion,
    ecosystem: params.ecosystem,
    purl: buildPurl(params.ecosystem, cleanName, cleanVersion),
    manifestFile: params.manifestFile,
    direct: params.direct,
    scope: params.scope,
    ...classification,
  };
}

function parsePackageJson(content: string, manifestFile: string, warnings: string[]): DiscoveredDependency[] {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(content) as Record<string, unknown>;
  } catch {
    warnings.push(`${manifestFile}: invalid JSON`);
    return [];
  }
  const sections: Array<[string, DiscoveredDependency["scope"]]> = [
    ["dependencies", "runtime"],
    ["devDependencies", "dev"],
    ["peerDependencies", "peer"],
    ["optionalDependencies", "optional"],
  ];
  const deps: DiscoveredDependency[] = [];
  for (const [field, scope] of sections) {
    const block = parsed[field];
    if (!block || typeof block !== "object" || Array.isArray(block)) continue;
    for (const [name, ver] of Object.entries(block as Record<string, unknown>)) {
      if (typeof ver !== "string") continue;
      deps.push(makeDep({ name, version: ver, ecosystem: "npm", manifestFile, direct: true, scope }));
    }
  }
  return deps;
}

function parsePackageLockJson(content: string, manifestFile: string, warnings: string[]): DiscoveredDependency[] {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(content) as Record<string, unknown>;
  } catch {
    warnings.push(`${manifestFile}: invalid JSON`);
    return [];
  }
  const deps: DiscoveredDependency[] = [];
  const packages = parsed.packages;
  if (packages && typeof packages === "object" && !Array.isArray(packages)) {
    const rootPkg = (packages as Record<string, Record<string, unknown>>)[""];
    const directNames = new Set<string>([
      ...Object.keys((rootPkg?.dependencies as Record<string, unknown>) ?? {}),
      ...Object.keys((rootPkg?.devDependencies as Record<string, unknown>) ?? {}),
      ...Object.keys((rootPkg?.optionalDependencies as Record<string, unknown>) ?? {}),
      ...Object.keys((rootPkg?.peerDependencies as Record<string, unknown>) ?? {}),
    ]);
    for (const [pkgPath, meta] of Object.entries(packages as Record<string, Record<string, unknown>>)) {
      if (!pkgPath || !meta || typeof meta !== "object") continue;
      const idx = pkgPath.lastIndexOf("node_modules/");
      if (idx === -1) continue;
      const name = pkgPath.slice(idx + "node_modules/".length);
      if (!name) continue;
      const version = typeof meta.version === "string" ? meta.version : "unspecified";
      const isDirect = !pkgPath.slice(0, idx).includes("node_modules/") && directNames.has(name);
      const scope: DiscoveredDependency["scope"] = meta.dev ? "dev" : meta.optional ? "optional" : "runtime";
      deps.push(makeDep({ name, version, ecosystem: "npm", manifestFile, direct: isDirect, scope }));
    }
    return deps;
  }

  // Lockfile v1 fallback
  const legacyDeps = parsed.dependencies;
  if (legacyDeps && typeof legacyDeps === "object" && !Array.isArray(legacyDeps)) {
    const walk = (tree: Record<string, Record<string, unknown>>, depth: number) => {
      if (depth > 8) return;
      for (const [name, meta] of Object.entries(tree)) {
        if (!meta || typeof meta !== "object") continue;
        const version = typeof meta.version === "string" ? meta.version : "unspecified";
        const scope: DiscoveredDependency["scope"] = meta.dev ? "dev" : "runtime";
        deps.push(makeDep({ name, version, ecosystem: "npm", manifestFile, direct: depth === 0, scope }));
        if (meta.dependencies && typeof meta.dependencies === "object" && !Array.isArray(meta.dependencies)) {
          walk(meta.dependencies as Record<string, Record<string, unknown>>, depth + 1);
        }
      }
    };
    walk(legacyDeps as Record<string, Record<string, unknown>>, 0);
  }
  return deps;
}

function parseRequirementsTxt(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.split("#")[0].trim();
    if (!line || line.startsWith("-") || line.startsWith("git+") || line.startsWith("http")) continue;
    const match = /^([A-Za-z0-9._-]+)(?:\[[^\]]+\])?[ \t]*([=<>!~]=?.*)?$/.exec(line);
    if (!match) continue;
    const name = match[1];
    const version = (match[2] ?? "unspecified").split(";")[0].trim() || "unspecified";
    deps.push(makeDep({ name, version, ecosystem: "pypi", manifestFile, direct: true, scope: "runtime" }));
  }
  return deps;
}

function parsePyprojectToml(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  // Extract PEP 621 dependencies = [ ... ] (manual scan — linear in input length)
  let searchFrom = 0;
  const depKeyword = "dependencies";
  while (true) {
    const depIdx = content.indexOf(depKeyword, searchFrom);
    if (depIdx < 0) break;
    searchFrom = depIdx + depKeyword.length;
    const eqIdx = content.indexOf("=", searchFrom);
    if (eqIdx < 0) break;
    if (content.slice(searchFrom, eqIdx).trim() !== "") continue;
    const bracketIdx = content.indexOf("[", eqIdx + 1);
    if (bracketIdx < 0) break;
    if (content.slice(eqIdx + 1, bracketIdx).trim() !== "") continue;
    const closeIdx = content.indexOf("]", bracketIdx + 1);
    if (closeIdx < 0) break;
    const items = content.slice(bracketIdx + 1, closeIdx).match(/["']([^"']+)["']/g) ?? [];
    for (const quoted of items) {
      const spec = quoted.slice(1, -1).trim();
    const parsed = /^([A-Za-z0-9._-]+)(?:\[[^\]]+\])?[ \t]*([=<>!~]=?.*)?$/.exec(spec);
      if (!parsed) continue;
      deps.push(makeDep({
        name: parsed[1],
        version: (parsed[2] ?? "unspecified").split(";")[0].trim() || "unspecified",
        ecosystem: "pypi",
        manifestFile,
        direct: true,
        scope: "runtime",
      }));
    }
    searchFrom = closeIdx + 1;
  }
  // Extract Poetry [tool.poetry.dependencies]
  const poetrySection = /\[tool\.poetry\.dependencies\]([^[]*)/.exec(content);
  if (poetrySection) {
    for (const line of poetrySection[1].split(/\r?\n/)) {
      const cleaned = line.split("#")[0].trim();
      if (!cleaned) continue;
      const eq = cleaned.indexOf("=");
      if (eq <= 0) continue;
      const name = cleaned.slice(0, eq).trim();
      const value = cleaned.slice(eq + 1).trim();
      if (!/^[A-Za-z0-9._-]+$/.test(name) || name.toLowerCase() === "python") continue;
      const verMatch = /["']([^"']+)["']/.exec(value);
      deps.push(makeDep({
        name,
        version: verMatch ? verMatch[1] : "unspecified",
        ecosystem: "pypi",
        manifestFile,
        direct: true,
        scope: "runtime",
      }));
    }
  }
  return deps;
}

function parseCargoToml(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  let currentScope: DiscoveredDependency["scope"] | null = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.split("#")[0].trim();
    if (!line) continue;
    if (line.startsWith("[")) {
      if (/^\[dependencies\]$/i.test(line)) currentScope = "runtime";
      else if (/^\[dev-dependencies\]$/i.test(line)) currentScope = "dev";
      else if (/^\[build-dependencies\]$/i.test(line)) currentScope = "build";
      else currentScope = null;
      continue;
    }
    if (!currentScope) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const name = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (!/^[A-Za-z0-9_-]+$/.test(name)) continue;
    let version = "unspecified";
    if (value.startsWith('"') || value.startsWith("'")) {
      const quote = value[0];
      const end = value.indexOf(quote, 1);
      if (end > 1) version = value.slice(1, end);
    } else {
      for (const part of value.split(",")) {
        const seg = part.trim();
        if (!seg.startsWith("version")) continue;
        const eq2 = seg.indexOf("=");
        if (eq2 < 0) continue;
        const raw = seg.slice(eq2 + 1).trim();
        const quote = raw[0];
        const end = quote === '"' || quote === "'" ? raw.indexOf(quote, 1) : -1;
        if (end > 1) version = raw.slice(1, end);
      }
    }
    deps.push(makeDep({ name, version, ecosystem: "cargo", manifestFile, direct: true, scope: currentScope }));
  }
  return deps;
}

function parseCargoLock(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  const blocks = content.split(/\[\[package\]\]/);
  for (const block of blocks.slice(1)) {
    const name = /name[ \t]*=[ \t]*"([^"]+)"/.exec(block)?.[1];
    const version = /version[ \t]*=[ \t]*"([^"]+)"/.exec(block)?.[1] ?? "unspecified";
    if (!name) continue;
    deps.push(makeDep({ name, version, ecosystem: "cargo", manifestFile, direct: false, scope: "runtime" }));
  }
  return deps;
}

function parseGoMod(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  let inRequireBlock = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("//")) continue;
    if (/^require[ \t]*\($/.test(trimmed)) {
      inRequireBlock = true;
      continue;
    }
    if (inRequireBlock && trimmed === ")") {
      inRequireBlock = false;
      continue;
    }
    const isIndirect = /\/\/[ \t]*indirect\b/.test(trimmed);
    const body = trimmed.split("//")[0].trim();
    const match = inRequireBlock
      ? /^([^ \t]+)[ \t]+([^ \t]+)$/.exec(body)
      : /^require[ \t]+([^ \t]+)[ \t]+([^ \t]+)$/.exec(body);
    if (!match) continue;
    deps.push(makeDep({
      name: match[1],
      version: match[2],
      ecosystem: "golang",
      manifestFile,
      direct: !isIndirect,
      scope: "runtime",
    }));
  }
  return deps;
}

function xmlTagValue(block: string, tag: string): string | undefined {
  const lower = block.toLowerCase();
  const normalized = tag.toLowerCase();
  const open = `<${normalized}>`;
  const start = lower.indexOf(open);
  if (start === -1) return undefined;
  const contentStart = start + open.length;
  const end = lower.indexOf(`</${normalized}>`, contentStart);
  if (end === -1) return undefined;
  const token = /^([^ \t\r\n<]+)/.exec(block.slice(contentStart, end).trim());
  return token?.[1];
}

function parsePomXml(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  const lower = content.toLowerCase();
  let pos = 0;
  // QT-62: linear index scanner — no lazy [\s\S]*? over a malformed document.
  while (pos < content.length) {
    const start = lower.indexOf("<dependency", pos);
    if (start === -1) break;
    const nameEnd = start + "<dependency".length;
    const next = content[nameEnd] ?? "";
    // Match the old \b boundary: a word char immediately after the tag name
    // means this is a different element (e.g. <dependencyManagement>).
    if (next && /[A-Za-z0-9_]/.test(next)) {
      pos = nameEnd;
      continue;
    }
    const tagEnd = content.indexOf(">", nameEnd);
    if (tagEnd === -1) break;
    const closeStart = lower.indexOf("</dependency>", tagEnd + 1);
    if (closeStart === -1) break;
    const block = content.slice(tagEnd + 1, closeStart);
    const groupId = xmlTagValue(block, "groupId");
    const artifactId = xmlTagValue(block, "artifactId");
    if (groupId && artifactId) {
      const version = xmlTagValue(block, "version") ?? "unspecified";
      const scopeRaw = xmlTagValue(block, "scope")?.toLowerCase();
      const scope: DiscoveredDependency["scope"] = scopeRaw === "test" ? "dev" : "runtime";
      deps.push(makeDep({
        name: `${groupId}:${artifactId}`,
        version,
        ecosystem: "maven",
        manifestFile,
        direct: true,
        scope,
      }));
    }
    pos = closeStart + "</dependency>".length;
  }
  return deps;
}

function parseGradle(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  const depRe = /\b(implementation|api|compileOnly|runtimeOnly|testImplementation)[ \t]*(?:\([ \t]*)?["']([^:"']+):([^:"']+)(?::([^"']+))?["']/g;
  let m: RegExpExecArray | null;
  while ((m = depRe.exec(content)) !== null) {
    const scope: DiscoveredDependency["scope"] = m[1] === "testImplementation" ? "dev" : "runtime";
    deps.push(makeDep({
      name: `${m[2]}:${m[3]}`,
      version: m[4] ?? "unspecified",
      ecosystem: "maven",
      manifestFile,
      direct: true,
      scope,
    }));
  }
  return deps;
}

function parseGemfile(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  for (const line of content.split(/\r?\n/)) {
    const m = /^[ \t]*gem[ \t]+["']([^"']+)["'](?:[ \t]*,[ \t]*["']([^"']+)["'])?/.exec(line);
    if (m) {
      deps.push(makeDep({
        name: m[1],
        version: m[2] ?? "unspecified",
        ecosystem: "rubygems",
        manifestFile,
        direct: true,
        scope: "runtime",
      }));
    }
  }
  return deps;
}

function parseGemfileLock(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  let inSpecs = false;
  for (const line of content.split(/\r?\n/)) {
    if (!inSpecs) {
      if (/^[ \t]*specs:[ \t]*$/.test(line)) inSpecs = true;
      continue;
    }
    if (line.trim() === "") break;
    const m = /^ {4}([A-Za-z0-9._-]+)[ \t]+\(([^)]+)\)/.exec(line);
    if (m) {
      deps.push(makeDep({
        name: m[1],
        version: m[2],
        ecosystem: "rubygems",
        manifestFile,
        direct: false,
        scope: "runtime",
      }));
    }
  }
  return deps;
}

function parseComposerJson(content: string, manifestFile: string, warnings: string[]): DiscoveredDependency[] {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(content) as Record<string, unknown>;
  } catch {
    warnings.push(`${manifestFile}: invalid JSON`);
    return [];
  }
  const deps: DiscoveredDependency[] = [];
  const sections: Array<[string, DiscoveredDependency["scope"]]> = [
    ["require", "runtime"],
    ["require-dev", "dev"],
  ];
  for (const [field, scope] of sections) {
    const block = parsed[field];
    if (!block || typeof block !== "object" || Array.isArray(block)) continue;
    for (const [name, ver] of Object.entries(block as Record<string, unknown>)) {
      if (typeof ver !== "string" || name === "php" || name.startsWith("ext-")) continue;
      deps.push(makeDep({ name, version: ver, ecosystem: "composer", manifestFile, direct: true, scope }));
    }
  }
  return deps;
}

/**
 * Discover and classify dependencies across one or more manifest/lockfile payloads.
 */
export function discoverDependencies(params: {
  files: ManifestInput[];
  projectName?: string;
}): DependencyDiscoveryResult {
  // QT-62: enforce the documented bundle bounds inside the service too, so
  // internal callers cannot feed unbounded documents to the parsers.
  if (!Array.isArray(params.files)) {
    throw new Error("Manifest bundle must be an array");
  }
  if (params.files.length > MAX_DEPENDENCY_FILES) {
    throw new Error(`At most ${MAX_DEPENDENCY_FILES} manifest files are allowed`);
  }
  let totalBytes = 0;
  for (const input of params.files) {
    if (!input || typeof input.filename !== "string" || typeof input.content !== "string") {
      throw new Error("Each manifest must have a filename and string content");
    }
    const size = Buffer.byteLength(input.content, "utf8");
    if (size > MAX_SINGLE_MANIFEST_BYTES) {
      throw new Error(
        `Manifest '${input.filename}' exceeds ${MAX_SINGLE_MANIFEST_BYTES} byte limit`,
      );
    }
    totalBytes += size;
  }
  if (totalBytes > MAX_DEPENDENCY_BUNDLE_BYTES) {
    throw new Error(
      `Total manifest payload exceeds ${MAX_DEPENDENCY_BUNDLE_BYTES} byte limit`,
    );
  }
  const timestamp = new Date().toISOString();
  const target = params.projectName?.trim() || "dependency-bundle";
  const warnings: string[] = [];
  const unsupported: string[] = [];
  const rawDeps: DiscoveredDependency[] = [];
  let filesProcessed = 0;

  for (const input of params.files) {
    const safeFile = sanitizeManifestFilename(input.filename);
    const base = path.posix.basename(safeFile).toLowerCase();

    if (base === "package.json") {
      filesProcessed += 1;
      rawDeps.push(...parsePackageJson(input.content, safeFile, warnings));
    } else if (base === "package-lock.json") {
      filesProcessed += 1;
      rawDeps.push(...parsePackageLockJson(input.content, safeFile, warnings));
    } else if (base === "requirements.txt" || /^requirements[-_.].*\.txt$/.test(base)) {
      filesProcessed += 1;
      rawDeps.push(...parseRequirementsTxt(input.content, safeFile));
    } else if (base === "pyproject.toml") {
      filesProcessed += 1;
      rawDeps.push(...parsePyprojectToml(input.content, safeFile));
    } else if (base === "cargo.toml") {
      filesProcessed += 1;
      rawDeps.push(...parseCargoToml(input.content, safeFile));
    } else if (base === "cargo.lock") {
      filesProcessed += 1;
      rawDeps.push(...parseCargoLock(input.content, safeFile));
    } else if (base === "go.mod") {
      filesProcessed += 1;
      rawDeps.push(...parseGoMod(input.content, safeFile));
    } else if (base === "pom.xml") {
      filesProcessed += 1;
      rawDeps.push(...parsePomXml(input.content, safeFile));
    } else if (base === "build.gradle" || base === "build.gradle.kts") {
      filesProcessed += 1;
      rawDeps.push(...parseGradle(input.content, safeFile));
    } else if (base === "gemfile") {
      filesProcessed += 1;
      rawDeps.push(...parseGemfile(input.content, safeFile));
    } else if (base === "gemfile.lock") {
      filesProcessed += 1;
      rawDeps.push(...parseGemfileLock(input.content, safeFile));
    } else if (base === "composer.json") {
      filesProcessed += 1;
      rawDeps.push(...parseComposerJson(input.content, safeFile, warnings));
    } else {
      unsupported.push(safeFile);
    }
  }

  // Deduplicate by (ecosystem, lowercased name, version), promoting direct=true if seen in both manifest and lockfile.
  const dedupedMap = new Map<string, DiscoveredDependency>();
  for (const dep of rawDeps) {
    const key = `${dep.ecosystem}:${dep.name.toLowerCase()}:${dep.version}`;
    const existing = dedupedMap.get(key);
    if (!existing) {
      dedupedMap.set(key, dep);
    } else if (dep.direct && !existing.direct) {
      dedupedMap.set(key, { ...existing, direct: true });
    }
  }

  const dependencies = Array.from(dedupedMap.values()).sort((a, b) =>
    `${a.ecosystem}:${a.name}:${a.version}`.localeCompare(`${b.ecosystem}:${b.name}:${b.version}`),
  );
  const cryptoDependencies = dependencies.filter((d) => d.isCryptographic);

  const byEcosystem: Record<string, number> = {};
  let directCount = 0;
  let transitiveCount = 0;
  let quantumVulnerableCount = 0;
  let hybridCapableCount = 0;
  let quantumSafeCount = 0;
  let symmetricSafeCount = 0;

  for (const dep of dependencies) {
    byEcosystem[dep.ecosystem] = (byEcosystem[dep.ecosystem] ?? 0) + 1;
    if (dep.direct) directCount += 1;
    else transitiveCount += 1;
    if (dep.quantumStatus === "quantum-vulnerable") quantumVulnerableCount += 1;
    else if (dep.quantumStatus === "hybrid-capable") hybridCapableCount += 1;
    else if (dep.quantumStatus === "quantum-safe") quantumSafeCount += 1;
    else if (dep.quantumStatus === "symmetric-safe") symmetricSafeCount += 1;
  }

  const findings: DependencyFinding[] = cryptoDependencies.map((dep) => ({
    type: "manifest_dependency",
    asset_type: "library",
    name: dep.name,
    version: dep.version,
    ecosystem: dep.ecosystem,
    purl: dep.purl,
    file: dep.manifestFile,
    algorithm: dep.algorithms[0] ?? "Unknown",
    algorithms: dep.algorithms,
    quantumStatus: dep.quantumStatus,
    criticality: dep.criticality,
    direct: dep.direct,
    recommendedReplacement: dep.recommendedReplacement,
    metadata: {
      ecosystem: dep.ecosystem,
      purl: dep.purl,
      direct: dep.direct,
      scope: dep.scope,
      engine_id: "qtrust-dependency-discovery-v1",
    },
  }));

  const components: CycloneDxComponent[] = dependencies.map((dep) => ({
    type: "library",
    name: dep.name,
    version: dep.version,
    purl: dep.purl,
    scope: dep.scope === "optional" ? "optional" : "required",
    properties: [
      { name: "qtrust:ecosystem", value: dep.ecosystem },
      { name: "qtrust:direct", value: String(dep.direct) },
      { name: "qtrust:cryptographic", value: String(dep.isCryptographic) },
      { name: "qtrust:quantum_status", value: dep.quantumStatus },
      { name: "qtrust:manifest_file", value: dep.manifestFile },
      ...(dep.algorithms.length ? [{ name: "qtrust:algorithms", value: dep.algorithms.join(",") }] : []),
    ],
  }));

  const cbom: CycloneDxCbom = {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp,
      tools: [{ vendor: "Q-Trust", name: "qtrust-dependency-discovery", version: "1.0.0" }],
      component: { type: "application", name: target },
    },
    components,
  };

  const cbomDigest = `0x${createHash("sha256")
    .update(JSON.stringify(components))
    .digest("hex")}`;

  return {
    target,
    scanType: "dependencies",
    cbomDigest,
    summary: {
      filesProcessed,
      filesUnsupported: unsupported,
      parseWarnings: warnings,
      totalDependencies: dependencies.length,
      directDependencies: directCount,
      transitiveDependencies: transitiveCount,
      cryptographicDependencies: cryptoDependencies.length,
      quantumVulnerableCount,
      hybridCapableCount,
      quantumSafeCount,
      symmetricSafeCount,
      byEcosystem,
    },
    dependencies,
    cryptoDependencies,
    findings,
    cbom,
    detector: {
      schema_version: 1,
      engine_id: "qtrust-dependency-discovery-v1",
      engine_type: "manifest_parser",
      inference: {
        ran: false,
        location: "backend",
        method: "deterministic_manifest_parsing",
      },
      model: null,
    },
    timestamp,
  };
}
