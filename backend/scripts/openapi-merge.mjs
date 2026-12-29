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
 * Strict drift check: every live operation must be documented and every
 * documented operation must still exist in the live route table. Deliberate
 * mismatches must fail; callers decide when the integrated schema is ready to
 * regenerate and gate.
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
