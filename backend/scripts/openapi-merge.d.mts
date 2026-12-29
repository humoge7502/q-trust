export interface OpenApiMergeResult {
  yaml: string;
  added: string[];
  removed: string[];
}

export function mergeOpenApi(
  existingYaml: string,
  liveSpec: Record<string, unknown>,
): OpenApiMergeResult;
