# Mission 3 — 06 Public Claims Audit (Phase 6)

Sweep method: repo-wide grep for `CodeBERT`, F1 figures, `AI-powered`,
confidence/calibration claims, production-ML and no-upload wording,
then read of every hit site. Verdicts: SUPPORTED / NEEDS-QUALIFIER /
FALSE / STALE. Corrections applied in this phase are marked ✎.

| # | Claim (short) | Location | Actual implementation | Verdict | Correction |
|---|---|---|---|---|---|
| C-1 | Snippet scan = CodeBERTa v4 lineage; response carries model_id + F1 0.9205 | `backend snippet-scan.ts`, `scan-panel.tsx`, pinned test | Regex engine; no model loaded | **FALSE — P0** | ✎ Phase 1: truthful identity v1 (`model: null`), UI label fixed, test rewritten |
| C-2 | "F1 0.9205 clean" (HF detector) | README:220, :461, :837; TRUTH_AUDIT; ROADMAP; COMPETITIVE_POSITIONING; RESEARCH_LANDSCAPE; hf-cards | Canonical E-CANON result (Phase 2 registry) | SUPPORTED | ✎ README now names the canonical ID + registry pointer; gate stated |
| C-3 | "0.9235 native" | README:461, TRUTH_AUDIT, ROADMAP, POSITIONING | Native split @ gate 0.50 (`ensemble_scores_v4_native.json: raw.by_decisive_gate.0.50`) — the gate-*selection* split | SUPPORTED, needs qualifier | ✎ README: "native at gate 0.50 (selection split, not the headline)" |
| C-4 | Legacy v1 "F1 0.9395" as clean result | TRUTH_AUDIT rows, ROADMAP, hf-card | 87.63% train-path overlap → memorization | **FALSE as generalization** (already labeled SUPERSEDED in those docs) | No new edit; registry keeps the warning machine-readable |
| C-5 | Stale F1 figure quoted as live error | `GAP_ANALYSIS_REPORT.md` (9 sites), `frontend research/page.tsx` | Corrected figure exists; research page presents it as a *corrected claim* row | STALE (GAP report) / SUPPORTED-with-context (research page) | ✎ Fossil banner on GAP report (Mission 3, dated); research page unchanged (its rows are correction narratives, gate-clean) |
| C-6 | "AI-powered migration planning / planner" | WHITEPAPER:5, :356 | GNN planner exists (planner-service + embedded ONNX twin); quality claims carry synthetic/LOO qualifiers elsewhere | SUPPORTED with existing qualifiers | None — τ figures in README carry synthetic-scale/LOO labels; gate forbids unqualified superiority wording |
| C-7 | "No upload / runs locally" (Space) | Space page, README:220 | Source has zero network calls in inference path; model fetched from HF CDN at load | SUPPORTED (source) | Live-wire capture NOT VERIFIED (Phase 4) — wording stands as source-backed |
| C-8 | "Detector confidence is calibrated" | TRUTH_AUDIT:30 | Cross-fitted temperature; ECE 0.1557→0.1387 residual | SUPPORTED as "*improved*, not solved" (doc already says so) | None |
| C-9 | "Production-ready across all four phases" | WHITEPAPER:5 | Demo-grade deployment; live acceptance incomplete (Phase 8) | NEEDS-QUALIFIER | Flagged here; whitepaper edit deferred to owner (O-6) — changing investor-facing prose is an owner call, recorded not silently rewritten |
| C-10 | "seed-pinned, deterministic" (training) | README:461 | seed 42 recorded; bit-exact retrain not guaranteed (Phase 3) | NEEDS-QUALIFIER | Registry/guide state the limit; README "deterministic" refers to split determinism — acceptable, noted |
| C-11 | HF card metric tables (corpus-v4 card) | `deploy/hf-cards/q-trust-code-corpus-v4.md` | Matches canonical registry rows | SUPPORTED | None |
| C-12 | Legacy v1 card "not a clean estimate" warning | `deploy/hf-cards/q-trust-codebert.md` | Correct + successor pointer present | SUPPORTED | None |

## Net effect

One FALSE→fixed (C-1, the P0), one STALE→bannered (C-5), two
qualifiers tightened (C-2/C-3), one owner-deferred (C-9). Everything
else already carried honest labeling from Missions 1–2 work — the
audit confirms rather than assumes that.
