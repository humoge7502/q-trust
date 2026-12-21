import { Type } from "@sinclair/typebox";
import {
  MAX_DEPENDENCY_FILES,
  MAX_SINGLE_MANIFEST_BYTES,
} from "../services/dependency-discovery.js";

const FreeformObject = Type.Object({}, { additionalProperties: true });

export const ManifestFileInputSchema = Type.Object(
  {
    filename: Type.String({ minLength: 1, maxLength: 260 }),
    content: Type.String({ minLength: 1, maxLength: MAX_SINGLE_MANIFEST_BYTES }),
  },
  { additionalProperties: false },
);

export const DependencyScanRequestSchema = Type.Object(
  {
    projectName: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    files: Type.Array(ManifestFileInputSchema, {
      minItems: 1,
      maxItems: MAX_DEPENDENCY_FILES,
    }),
  },
  { additionalProperties: false },
);

export const DependencyDetectorSchema = Type.Object(
  {
    schema_version: Type.Literal(1),
    engine_id: Type.Literal("qtrust-dependency-discovery-v1"),
    engine_type: Type.Literal("manifest_parser"),
    inference: Type.Object(
      {
        ran: Type.Literal(false),
        location: Type.Literal("backend"),
        method: Type.Literal("deterministic_manifest_parsing"),
      },
      { additionalProperties: false },
    ),
    model: Type.Null(),
  },
  { additionalProperties: false },
);

export const DependencyScanResponseSchema = Type.Object({
  target: Type.String(),
  scanType: Type.Literal("dependencies"),
  cbomDigest: Type.String({ pattern: "^0x[0-9a-f]{64}$" }),
  summary: Type.Object({
    filesProcessed: Type.Integer(),
    filesUnsupported: Type.Array(Type.String()),
    parseWarnings: Type.Array(Type.String()),
    totalDependencies: Type.Integer(),
    directDependencies: Type.Integer(),
    transitiveDependencies: Type.Integer(),
    cryptographicDependencies: Type.Integer(),
    quantumVulnerableCount: Type.Integer(),
    hybridCapableCount: Type.Integer(),
    quantumSafeCount: Type.Integer(),
    symmetricSafeCount: Type.Integer(),
    byEcosystem: Type.Record(Type.String(), Type.Integer()),
  }),
  dependencies: Type.Array(FreeformObject),
  cryptoDependencies: Type.Array(FreeformObject),
  findings: Type.Array(FreeformObject),
  cbom: FreeformObject,
  detector: DependencyDetectorSchema,
  timestamp: Type.String(),
});

export const SupportedEcosystemsResponseSchema = Type.Object({
  ecosystems: Type.Array(
    Type.Object({
      ecosystem: Type.String(),
      files: Type.Array(Type.String()),
      transitiveSupport: Type.Boolean(),
    }),
  ),
  limits: Type.Object({
    maxFiles: Type.Integer(),
    maxSingleFileBytes: Type.Integer(),
    maxTotalBytes: Type.Integer(),
  }),
});
