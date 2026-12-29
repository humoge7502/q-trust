export interface OpenApiMergeResult {
  yaml: string;
  added: string[];
  removed: string[];
}

export function mergeOpenApi(
  existingYaml: string,
  liveSpec: Record<string, unknown>,
): OpenApiMergeResult;

export interface OpenApiDriftCheck {
  ok: boolean;
  added: string[];
  removed: string[];
  unexpected: string[];
}

export function checkOpenApiDrift(
  existingYaml: string,
  liveSpec: Record<string, unknown>,
): OpenApiDriftCheck;
