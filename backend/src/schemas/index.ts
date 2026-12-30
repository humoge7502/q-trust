import { Type } from "@sinclair/typebox";

const FreeformObject = Type.Object({}, { additionalProperties: true });
const FindingItem = FreeformObject;
const MAX_COMPUTE_FINDINGS = 2000;

export const ErrorResponseSchema = Type.Object({
  error: Type.String(),
  code: Type.Optional(Type.String()),
  required_scope: Type.Optional(Type.String()),
});

export const ScanRequestSchema = Type.Object({
  directory: Type.String({ minLength: 1 }),
});

export const ScanFullRequestSchema = Type.Object({
  target: Type.String({ minLength: 1 }),
  includeSource: Type.Optional(Type.Boolean()),
  includeManifests: Type.Optional(Type.Boolean()),
});

export const ScanRepoRequestSchema = Type.Object({
  repo: Type.String({ minLength: 3, maxLength: 201 }),
  ref: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  scanType: Type.Optional(
    Type.Union([Type.Literal("source"), Type.Literal("manifests"), Type.Literal("full")]),
  ),
});

export const ScanRepoResponseSchema = Type.Object({
  repo: Type.String(),
  ref: Type.Optional(Type.String()),
  /** Immutable resolved commit SHA the archive was fetched at (R-1). */
  commitSha: Type.String({ pattern: "^[0-9a-f]{40}$" }),
  /** Deterministic bound assessment manifest (R-1). */
  manifest: FreeformObject,
  findings: Type.Array(FindingItem),
  scanType: Type.Union([
    Type.Literal("source"),
    Type.Literal("manifests"),
    Type.Literal("full"),
  ]),
  filesScanned: Type.Optional(Type.Integer()),
  detector: Type.Optional(FreeformObject),
  timestamp: Type.String(),
});

export const ScanResponseSchema = Type.Object({
  directory: Type.Optional(Type.String()),
  target: Type.Optional(Type.String()),
  findings: Type.Array(FindingItem),
  scanType: Type.Union([
    Type.Literal("source"),
    Type.Literal("manifests"),
    Type.Literal("full"),
  ]),
  timestamp: Type.String(),
});

export const RiskScoreSchema = Type.Object({
  findings: Type.Array(FindingItem, { maxItems: MAX_COMPUTE_FINDINGS }),
  // QT-14: roadmap cost input — must be a finite non-negative number when
  // present (was unchecked: NaN/negative produced nonsense totals).
  dailyRate: Type.Optional(Type.Number({ minimum: 0 })),
});

export const ScoredFindingsResponseSchema = Type.Object({
  findings: Type.Array(FreeformObject),
});

export const ComplianceEvaluateSchema = Type.Object({
  findings: Type.Array(FindingItem, { maxItems: MAX_COMPUTE_FINDINGS }),
  framework: Type.String({ minLength: 1, maxLength: 16 }),
});

export const ComplianceEvaluateResponseSchema = Type.Object({
  framework: Type.String(),
  results: Type.Array(FreeformObject),
  compliant: Type.Integer(),
  nonCompliant: Type.Integer(),
  total: Type.Integer(),
});

export const PlanRequestSchema = Type.Object(
  {
    cbom: Type.Object(
      {
        assets: Type.Array(FreeformObject, { minItems: 1, maxItems: 500 }),
      },
      { additionalProperties: true },
    ),
    deadline: Type.Optional(Type.String({ maxLength: 64 })),
  },
  { additionalProperties: false },
);

export const PqcVerifySchema = Type.Object(
  {
    algorithm: Type.Union([
      Type.Literal("Ed25519"),
      Type.Literal("ECDSA-P256"),
      Type.Literal("ML-KEM-512"),
      Type.Literal("ML-KEM-768"),
      Type.Literal("ML-KEM-1024"),
      Type.Literal("ML-DSA-44"),
      Type.Literal("ML-DSA-65"),
      Type.Literal("ML-DSA-87"),
      Type.Literal("SLH-DSA-SHA2-128f"),
    ]),
    message: Type.Optional(Type.String({ maxLength: 4096 })),
    tamperTest: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const CertifyIssueSchema = Type.Object(
  {
    org: Type.Optional(Type.String({ maxLength: 64 })),
    policy: Type.Optional(Type.String({ maxLength: 128 })),
    validity_days: Type.Optional(Type.Any()),
    evidence_limit: Type.Optional(Type.Any()),
    redacted: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const CertifyVerifySchema = Type.Object(
  {
    bundle: Type.Optional(Type.Any()),
    check_chain: Type.Optional(Type.Boolean()),
    // QT-66: route-level validation rejects non-boolean values with the stable
    // `invalid_trust_anchor` code, so this is Any() like the pin fields above.
    allow_any_issuer: Type.Optional(Type.Any()),
    trust_anchor_did: Type.Optional(Type.Any()),
    trust_anchor_dids: Type.Optional(Type.Any()),
  },
  { additionalProperties: false },
);

const LedgerEntrySchema = Type.Object({
  version: Type.String(),
  data: FreeformObject,
  integrityHash: Type.String(),
  previousHash: Type.String(),
  chainIndex: Type.Integer(),
});

export const EvidenceCreateSchema = Type.Object({
  scanResultHash: Type.String({ minLength: 1, maxLength: 256 }),
  scanTarget: Type.String({ minLength: 1, maxLength: 512 }),
  findingsCount: Type.Integer({ minimum: 0, maximum: 1_000_000 }),
  riskSummary: FreeformObject,
});

export const EvidenceCreateResponseSchema = Type.Object({
  ledger: LedgerEntrySchema,
});

export const EvidenceErrorResponseSchema = Type.Object({
  error: Type.String(),
  code: Type.Optional(Type.String()),
  scope: Type.Optional(Type.String()),
  limit: Type.Optional(Type.Integer()),
});

export const EvidenceVerifySchema = Type.Object({
  ledger: Type.Object(
    {
      data: FreeformObject,
      integrityHash: Type.String({ minLength: 1 }),
    },
    { additionalProperties: true },
  ),
});

export const EvidenceVerifyResponseSchema = Type.Object(
  {
    valid: Type.Boolean(),
  },
  { additionalProperties: true },
);

export const CredentialVerifySchema = Type.Object({
  presentation: FreeformObject,
  verifier_did: Type.Optional(Type.String()),
});

// QT-13: bounds mirror contracts/src/lib/StringBounds.sol — the API must
// reject what the contracts would revert on, not pass validation and fail
// on-chain. Keep in sync with ID_MAX / URI_MAX / DID_MAX there.
export const CONTRACT_ID_MAX = 64;
export const CONTRACT_URI_MAX = 512;
export const CONTRACT_DID_MAX = 128;

/** Relay nonce: safe-integer number, or decimal string (no precision loss). */
const RelayNonce = Type.Union([
  Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  Type.String({ pattern: "^[0-9]+$", maxLength: 78 }),
]);

const HexAddress = Type.String({ pattern: "^0x[0-9a-fA-F]{40}$" });
const HexBytes32 = Type.String({ pattern: "^0x[0-9a-fA-F]{64}$" });
const HexSignature = Type.String({ pattern: "^0x[0-9a-fA-F]{130}$" });
// D-13: optional declared organisation for relay scope checks — a 0x org
// address (env tenant-key binding) or a did:qtrust:org:<id> DID (tenant
// API-key / enterprise-JWT binding). Not part of any EIP-712 message.
const RelayOrgDid = Type.Optional(
  Type.String({ minLength: 1, maxLength: 512, pattern: "^(0x[0-9a-fA-F]{40}|did:\\S+)$" }),
);

// Mirrors AuditRegistry.postAuditSigned(address orgDid, uint8 result,
// uint256 assetsReviewed, uint256 assetsMigrated, bytes32 reportHash,
// string reportURI, uint256 nonce, bytes signature)
export const RelayAuditBodySchema = Type.Object({
  orgDid: HexAddress,
  result: Type.Integer({ minimum: 0, maximum: 3, description: "AuditResult enum: 0 Pending, 1 Passed, 2 Failed, 3 Conditional" }),
  assetsReviewed: Type.Integer({ minimum: 0 }),
  assetsMigrated: Type.Integer({ minimum: 0 }),
  reportHash: HexBytes32,
  reportURI: Type.String({ minLength: 1, maxLength: CONTRACT_URI_MAX }),
  nonce: RelayNonce,
  deadline: RelayNonce,
  signature: HexSignature,
});

// Mirrors VendorRegistry.attestProductSigned(string productId, string version,
// string algorithm, bool supported, string evidenceURI, uint256 nonce, bytes signature)
export const RelayAttestationBodySchema = Type.Object({
  productId: Type.String({ minLength: 1, maxLength: CONTRACT_ID_MAX }),
  version: Type.String({ minLength: 1, maxLength: CONTRACT_ID_MAX }),
  algorithm: Type.String({ minLength: 1, maxLength: CONTRACT_ID_MAX }),
  supported: Type.Boolean(),
  evidenceURI: Type.Optional(Type.String({ maxLength: CONTRACT_URI_MAX })),
  nonce: RelayNonce,
  deadline: RelayNonce,
  signature: HexSignature,
});

// Mirrors AssetRegistry.registerCBOMSigned(bytes32 cbomHash,
// string metadataURI, uint256 nonce, bytes signature)
export const RelayCBOMBodySchema = Type.Object({
  cbomHash: HexBytes32,
  metadataURI: Type.Optional(Type.String({ maxLength: CONTRACT_URI_MAX })),
  orgDid: RelayOrgDid,
  nonce: RelayNonce,
  deadline: RelayNonce,
  signature: HexSignature,
});

// Mirrors MigrationRegistry.recordMigrationSigned(...)
export const RelayMigrationBodySchema = Type.Object({
  migrationId: HexBytes32,
  assetId: HexBytes32,
  fromAlgorithm: Type.String({ minLength: 1, maxLength: CONTRACT_ID_MAX }),
  toAlgorithm: Type.String({ minLength: 1, maxLength: CONTRACT_ID_MAX }),
  evidenceHash: HexBytes32,
  evidenceURI: Type.Optional(Type.String({ maxLength: CONTRACT_URI_MAX })),
  orgDid: RelayOrgDid,
  nonce: RelayNonce,
  deadline: RelayNonce,
  signature: HexSignature,
});

// QT-14: operator write routes (/v1/write/*) previously validated bodies
// by hand (and threw TypeError→500 on a missing body). Bounds mirror
// StringBounds.sol via the CONTRACT_* constants above.
export const WriteCBOMSchema = Type.Object({
  cbomHash: HexBytes32,
  metadataURI: Type.Optional(Type.String({ maxLength: CONTRACT_URI_MAX })),
  orgDid: RelayOrgDid,
});

export const WriteAttestationSchema = Type.Object({
  productId: Type.String({ minLength: 1, maxLength: CONTRACT_ID_MAX }),
  version: Type.String({ minLength: 1, maxLength: CONTRACT_ID_MAX }),
  algorithm: Type.String({ minLength: 1, maxLength: CONTRACT_ID_MAX }),
  supported: Type.Optional(Type.Boolean()),
  evidenceURI: Type.Optional(Type.String({ maxLength: CONTRACT_URI_MAX })),
  orgDid: RelayOrgDid,
});

export const WriteMigrationSchema = Type.Object({
  migrationId: HexBytes32,
  assetId: HexBytes32,
  fromAlgorithm: Type.String({ minLength: 1, maxLength: CONTRACT_ID_MAX }),
  toAlgorithm: Type.String({ minLength: 1, maxLength: CONTRACT_ID_MAX }),
  evidenceHash: Type.Optional(HexBytes32),
  evidenceURI: Type.Optional(Type.String({ maxLength: CONTRACT_URI_MAX })),
  orgDid: RelayOrgDid,
});

export const EvaluateSchema = Type.Object({
  subject_did: Type.String({ minLength: 1, maxLength: 512 }),
  policy_id: Type.String({ minLength: 1, maxLength: 512 }),
  policy_version: Type.String({ minLength: 1, maxLength: 512 }),
  evidence: Type.Optional(
    Type.Array(
      Type.Object(
        {
          evidence_id: Type.String({ maxLength: 512 }),
          evidence_type: Type.String({ maxLength: 128 }),
          claims: FreeformObject,
        },
        { additionalProperties: true },
      ),
      { maxItems: 100 },
    ),
  ),
});

export const CredentialIssueSchema = Type.Object({
  schema_id: Type.Optional(Type.String({ maxLength: CONTRACT_DID_MAX })),
  subject_did: Type.String({ minLength: 1, maxLength: 512 }),
  claims: Type.Optional(Type.Record(Type.String({ maxLength: 128 }), FreeformObject)),
  expiration_date: Type.Optional(Type.String({ maxLength: 64 })),
});

export const PassportCreateSchema = Type.Object({
  project_name: Type.Optional(Type.String({ maxLength: 200 })),
  org_did: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 512 })])),
  cbom_hash: Type.Optional(Type.String({ maxLength: 128 })),
  assets: Type.Array(
    Type.Object(
      {
        asset_id: Type.Optional(Type.String({ maxLength: 128 })),
        algorithm: Type.Optional(Type.String({ maxLength: CONTRACT_ID_MAX })),
        criticality: Type.Optional(Type.String({ maxLength: 64 })),
        pqc_ready: Type.Optional(Type.Boolean()),
        file: Type.Optional(Type.String({ maxLength: 512 })),
        severity: Type.Optional(Type.String({ maxLength: 64 })),
        verified_migration: Type.Optional(Type.Boolean()),
      },
      { additionalProperties: true },
    ),
    { minItems: 1, maxItems: 500 },
  ),
});

export const AdviseSchema = Type.Object({
  assets: Type.Array(FreeformObject, { minItems: 1, maxItems: 100 }),
  deps: Type.Optional(
    Type.Object(
      { edges: Type.Optional(Type.Array(Type.Array(Type.Number(), { maxItems: 2 }), { maxItems: 1000 })) },
      { additionalProperties: true },
    ),
  ),
});

export const SideChannelAnalyzeSchema = Type.Object({
  simulated: Type.Optional(Type.Boolean({ default: true })),
  leakage_prob: Type.Optional(Type.Number({ minimum: 0, maximum: 1, default: 0 })),
  implementation_cmd: Type.Optional(Type.Array(Type.String({ maxLength: 256 }), { maxItems: 8 })),
  n_traces: Type.Optional(Type.Integer({ minimum: 100, maximum: 50_000, default: 10_000 })),
});

export const AnomalyScoreSchema = Type.Object({
  cbom: FreeformObject,
});

const WebhookEventName = Type.String({ pattern: "^[A-Za-z0-9_.:-]{1,128}$" });

export const WebhookSubscribeSchema = Type.Object({
  address: HexAddress,
  url: Type.String({ minLength: 1, maxLength: 2048 }),
  secret: Type.Optional(Type.String({ maxLength: 512 })),
  events: Type.Optional(Type.Array(WebhookEventName, { maxItems: 32 })),
});

export const WebhookUnsubscribeSchema = Type.Object({
  address: HexAddress,
  url: Type.String({ minLength: 1, maxLength: 2048 }),
  events: Type.Optional(Type.Array(WebhookEventName, { maxItems: 32 })),
});

export const RLPlanSchema = Type.Object({
  cbom: FreeformObject,
});

export const ScanSnippetRequestSchema = Type.Object({
  code: Type.String({ minLength: 1, maxLength: 65536 }),
  filename: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  language: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
});

/**
 * Truthful detector identity for the snippet pattern engine (Mission 3).
 * Closed shape: no model fields exist, so a response can never assert an
 * ML checkpoint ran. `additionalProperties: false` keeps Fastify response
 * serialization from silently passing through mislabeled fields.
 */
export const SnippetDetectorSchema = Type.Object(
  {
    schema_version: Type.Literal(1),
    engine_id: Type.Literal("qtrust-pattern-ast-v1"),
    engine_type: Type.Literal("pattern"),
    inference: Type.Object(
      {
        ran: Type.Literal(false),
        location: Type.Literal("backend"),
        method: Type.Literal("regex_pattern_matching"),
      },
      { additionalProperties: false },
    ),
    model: Type.Null(),
  },
  { additionalProperties: false },
);

export const ScanSnippetResponseSchema = Type.Object({
  target: Type.String(),
  scanType: Type.Literal("snippet"),
  language: Type.String(),
  linesScanned: Type.Integer(),
  findings: Type.Array(FindingItem),
  detector: SnippetDetectorSchema,
  timestamp: Type.String(),
});
