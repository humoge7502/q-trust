import { createHash } from "node:crypto";
import { parse, stringify } from "yaml";

/**
 * Merge the live Fastify swagger paths into the hand-authored OpenAPI
 * document. Existing rich path/component documentation is preserved; routes
 * missing from the document are added from the live spec with a deterministic
 * operationId. Operations removed from the live route table are dropped.
 */
export function mergeOpenApi(existingYaml, liveSpec) {
  const existing = parse(existingYaml) ?? {};
  const merged = { ...existing };
  const oldPaths = existing.paths ?? {};
  const livePaths = liveSpec.paths ?? {};

  merged.openapi = existing.openapi ?? liveSpec.openapi ?? "3.0.3";
  merged.info = {
    ...(liveSpec.info ?? {}),
    ...(existing.info ?? {}),
    ...(liveSpec.info?.version ? { version: liveSpec.info.version } : {}),
  };
  merged.servers = existing.servers ?? liveSpec.servers;

  const usedIds = new Set();
  for (const ops of Object.values(oldPaths)) {
    for (const op of Object.values(ops ?? {})) {
      if (op && typeof op === "object" && typeof op.operationId === "string") {
        usedIds.add(op.operationId);
      }
    }
  }

  const added = [];
  const removed = [];
  const paths = {};
  for (const [path, liveOps] of Object.entries(livePaths)) {
    const oldOps = oldPaths[path] ?? {};
    const operations = {};
    for (const method of Object.keys(liveOps).sort()) {
      const liveOp = liveOps[method];
      const existingOp = oldOps[method];
      const op = structuredClone(existingOp ?? liveOp);
      if (!op.operationId) {
        const base = `${method.toLowerCase()}_${path
          .replace(/[^a-zA-Z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "")}`;
        let candidate = base;
        let suffix = 2;
        while (usedIds.has(candidate)) {
          candidate = `${base}_${suffix}`;
          suffix += 1;
        }
        op.operationId = candidate;
        usedIds.add(candidate);
      }
      operations[method] = op;
      if (!existingOp) added.push(`${method.toUpperCase()} ${path}`);
    }
    for (const method of Object.keys(oldOps)) {
      if (!(method in liveOps)) removed.push(`${method.toUpperCase()} ${path}`);
    }
    paths[path] = operations;
  }
  for (const [path, oldOps] of Object.entries(oldPaths)) {
    if (!(path in livePaths)) {
      for (const method of Object.keys(oldOps ?? {})) {
        removed.push(`${method.toUpperCase()} ${path}`);
      }
    }
  }

  merged.paths = Object.fromEntries(
    Object.entries(paths).sort(([left], [right]) => left.localeCompare(right)),
  );
  return {
    yaml: stringify(merged, { lineWidth: 0 }),
    added: added.sort(),
    removed: removed.sort(),
  };
}

/**
 * Strict route-table drift check: every live operation must be documented and
 * every documented operation must still exist in the live route table, with
 * matching operationIds. This intentionally checks the route table only —
 * request/response schema drift is covered separately by
 * `checkRequestSchemaContract` (QT-93 review).
 */
export function checkOpenApiDrift(existingYaml, liveSpec) {
  const { added, removed } = mergeOpenApi(existingYaml, liveSpec);
  const existing = parse(existingYaml) ?? {};
  const operationIdChanges = [];
  for (const [path, operations] of Object.entries(existing.paths ?? {})) {
    for (const [method, documented] of Object.entries(operations ?? {})) {
      const live = liveSpec.paths?.[path]?.[method];
      if (!live || !documented || typeof documented !== "object") continue;
      if (
        typeof documented.operationId === "string" &&
        typeof live.operationId === "string" &&
        documented.operationId !== live.operationId
      ) {
        operationIdChanges.push(
          `operationId: ${method.toUpperCase()} ${path} ` +
            `(documented ${documented.operationId}, live ${live.operationId})`,
        );
      }
    }
  }
  const unexpected = [
    ...added.map((operation) => `added: ${operation}`),
    ...removed.map((operation) => `removed: ${operation}`),
    ...operationIdChanges.sort(),
  ];
  return {
    ok: unexpected.length === 0,
    added,
    removed,
    unexpected,
  };
}

/* ── Request-schema contract check (QT-93 review) ───────────────────────── */

function resolveSchemaRef(node, root, seen = new Set()) {
  if (!node || typeof node !== "object") return node;
  if (typeof node.$ref === "string") {
    const match = /^#\/components\/schemas\/(.+)$/.exec(node.$ref);
    if (match && !seen.has(node.$ref)) {
      seen.add(node.$ref);
      return resolveSchemaRef(root.components?.schemas?.[match[1]], root, seen);
    }
    return {};
  }
  return node;
}

/**
 * Structural request-schema shape: type, required list and property names/types
 * (recursively). Nullable unions collapse to the non-null member so nullable
 * style differences do not create noise; annotations (description, examples,
 * patterns) are ignored — the contract is the request's structural shape.
 */
function schemaShape(schema, root, depth = 0) {
  const resolved = resolveSchemaRef(schema, root);
  if (!resolved || typeof resolved !== "object" || depth > 8) return { t: "unknown" };
  const union = Array.isArray(resolved.anyOf)
    ? resolved.anyOf
    : Array.isArray(resolved.oneOf)
      ? resolved.oneOf
      : null;
  if (union) {
    const nonNull = union.filter((member) => {
      const resolvedMember = resolveSchemaRef(member, root);
      return !(resolvedMember && resolvedMember.type === "null");
    });
    if (nonNull.length === 1) return schemaShape(nonNull[0], root, depth + 1);
    return {
      t: "union",
      of: nonNull
        .map((member) => schemaShape(member, root, depth + 1))
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
    };
  }
  const types = Array.isArray(resolved.type)
    ? [...resolved.type].sort()
    : resolved.type
      ? [resolved.type]
      : resolved.properties
        ? ["object"]
        : ["unknown"];
  const shape = { t: types.join("|") };
  if (Array.isArray(resolved.required) && resolved.required.length > 0) {
    shape.req = [...resolved.required].sort();
  }
  if (resolved.properties && typeof resolved.properties === "object") {
    shape.props = {};
    for (const key of Object.keys(resolved.properties).sort()) {
      shape.props[key] = schemaShape(resolved.properties[key], root, depth + 1);
    }
  }
  if (resolved.items) shape.items = schemaShape(resolved.items, root, depth + 1);
  return shape;
}

function jsonRequestSchema(operation) {
  return operation?.requestBody?.content?.["application/json"]?.schema ?? null;
}

function schemaDigest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

/**
 * Request-schema contract check, separate from the route-table drift check.
 * For every live operation that declares a JSON request body, compare the
 * structural request shape (type / required / property names / nested types)
 * with the documented operation. Pre-existing documented gaps are pinned by
 * digest in the baseline (`openapi-schema-baseline.json`): the baseline is an
 * explicit override list that must shrink — a new or changed divergence fails
 * (`newDrifts`), and a pinned entry that no longer drifts fails as stale.
 * Response schemas are not compared because Fastify does not emit response
 * JSON schemas for these routes; the hand-authored document owns those.
 */
export function checkRequestSchemaContract(existingYaml, liveSpec, baseline = {}) {
  const existing = parse(existingYaml) ?? {};
  const known = baseline && typeof baseline === "object" ? baseline : {};
  const drifts = [];
  for (const [path, liveOps] of Object.entries(liveSpec.paths ?? {})) {
    for (const [method, liveOp] of Object.entries(liveOps ?? {})) {
      const liveSchema = jsonRequestSchema(liveOp);
      if (!liveSchema) continue;
      const operation = `${method.toUpperCase()} ${path}`;
      const documentedOp = existing.paths?.[path]?.[method];
      const documentedSchema = jsonRequestSchema(documentedOp);
      const liveShape = schemaShape(liveSchema, liveSpec);
      const documentedShape = documentedOp
        ? documentedSchema
          ? schemaShape(documentedSchema, existing)
          : { missing: "documented request body" }
        : { missing: "documented operation" };
      if (JSON.stringify(liveShape) !== JSON.stringify(documentedShape)) {
        drifts.push({
          operation,
          digest: schemaDigest({ live: liveShape, documented: documentedShape }),
          live: liveShape,
          documented: documentedShape,
        });
      }
    }
  }
  const driftByOperation = new Map(drifts.map((drift) => [drift.operation, drift]));
  const newDrifts = drifts
    .filter((drift) => known[drift.operation] !== drift.digest)
    .map(({ operation, digest }) => ({ operation, digest }));
  const staleBaseline = Object.keys(known)
    .filter((operation) => {
      const drift = driftByOperation.get(operation);
      return !drift || drift.digest !== known[operation];
    })
    .sort();
  return {
    ok: newDrifts.length === 0 && staleBaseline.length === 0,
    drifts: drifts.map(({ operation, digest }) => ({ operation, digest })),
    newDrifts,
    staleBaseline,
  };
}

function jsonResponseSchemas(operation) {
  const schemas = [];
  for (const [status, response] of Object.entries(operation?.responses ?? {}).sort(
    ([left], [right]) => left.localeCompare(right),
  )) {
    const schema = response?.content?.["application/json"]?.schema;
    if (schema) schemas.push({ status, schema });
  }
  return schemas;
}

/**
 * Response-schema contract check, separate from route-table and request-body
 * checks. Every live operation that declares an application/json response
 * schema is compared with the documented response for the same status. This
 * catches changed live response shapes even when path and operationId stay the
 * same. Pre-existing documented gaps are pinned by digest in
 * `openapi-response-schema-baseline.json` and must shrink; new or changed
 * drift fails. Documented-only error responses remain hand-authored because
 * Fastify handlers may reply with them without declaring response schemas.
 */
export function checkResponseSchemaContract(existingYaml, liveSpec, baseline = {}) {
  const existing = parse(existingYaml) ?? {};
  const known = baseline && typeof baseline === "object" ? baseline : {};
  const drifts = [];
  for (const [path, liveOps] of Object.entries(liveSpec.paths ?? {})) {
    for (const [method, liveOp] of Object.entries(liveOps ?? {})) {
      const liveResponses = jsonResponseSchemas(liveOp);
      if (liveResponses.length === 0) continue;
      const methodName = method.toUpperCase();
      const documentedOp = existing.paths?.[path]?.[method];
      for (const { status, schema: liveSchema } of liveResponses) {
        const operation = `${methodName} ${path} ${status}`;
        const documentedSchema =
          documentedOp?.responses?.[status]?.content?.["application/json"]?.schema;
        const liveShape = schemaShape(liveSchema, liveSpec);
        const documentedShape = documentedOp
          ? documentedSchema
            ? schemaShape(documentedSchema, existing)
            : { missing: "documented response schema" }
          : { missing: "documented operation" };
        if (JSON.stringify(liveShape) !== JSON.stringify(documentedShape)) {
          drifts.push({
            operation,
            digest: schemaDigest({ live: liveShape, documented: documentedShape }),
            live: liveShape,
            documented: documentedShape,
          });
        }
      }
    }
  }
  const driftByOperation = new Map(drifts.map((drift) => [drift.operation, drift]));
  const newDrifts = drifts
    .filter((drift) => known[drift.operation] !== drift.digest)
    .map(({ operation, digest }) => ({ operation, digest }));
  const staleBaseline = Object.keys(known)
    .filter((operation) => {
      const drift = driftByOperation.get(operation);
      return !drift || drift.digest !== known[operation];
    })
    .sort();
  return {
    ok: newDrifts.length === 0 && staleBaseline.length === 0,
    drifts: drifts.map(({ operation, digest }) => ({ operation, digest })),
    newDrifts,
    staleBaseline,
  };
}
