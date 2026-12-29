export interface LintMessageLike {
  severity?: number;
  ruleId?: string | null;
}

export interface LintResultLike {
  messages?: LintMessageLike[];
}

export interface LintWarningSummary {
  errors: number;
  warnings: number;
  byRule: Record<string, number>;
}

export interface LintWarningBaseline {
  total: number;
  byRule?: Record<string, number>;
  updatedAt?: string;
}

export interface LintWarningRegression {
  rule: string;
  actual: number;
  allowed: number;
}

export interface LintWarningComparison {
  ok: boolean;
  regressions: LintWarningRegression[];
  improvements: LintWarningRegression[];
}

export function summarizeLintResults(results: LintResultLike[]): LintWarningSummary;

export function compareWarningBaseline(
  summary: LintWarningSummary,
  baseline: LintWarningBaseline,
): LintWarningComparison;
