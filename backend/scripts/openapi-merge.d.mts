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

export interface RequestSchemaDrift {
  operation: string;
  digest: string;
}

export interface RequestSchemaContractCheck {
  ok: boolean;
  drifts: RequestSchemaDrift[];
  newDrifts: RequestSchemaDrift[];
  staleBaseline: string[];
}

export function checkRequestSchemaContract(
  existingYaml: string,
  liveSpec: Record<string, unknown>,
  baseline?: Record<string, string>,
): RequestSchemaContractCheck;

export interface ResponseSchemaDrift {
  operation: string;
  digest: string;
}

export interface ResponseSchemaContractCheck {
  ok: boolean;
  drifts: ResponseSchemaDrift[];
  newDrifts: ResponseSchemaDrift[];
  staleBaseline: string[];
}

export function checkResponseSchemaContract(
  existingYaml: string,
  liveSpec: Record<string, unknown>,
  baseline?: Record<string, string>,
): ResponseSchemaContractCheck;
