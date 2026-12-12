# Mission 3 — 04 HF Space Acceptance (Phase 4)

Repo: `KRISHNAPURI/q-trust-scanner` @ `d4b68b3394c2b154a16b82be3ee7d04d9481bcf3`.
Method: Hub API + deployed-file fetch this session; browser-pane live
attempt; full source audit of `deploy/hf-space/index.html`.

## Four-level verdict (kept separate on purpose)

| Level | Verdict | Evidence |
|---|---|---|
| Deployment (HF runtime) | **VERIFIED** | API this session: `runtime.stage = RUNNING`, replicas 1/1, sha `d4b68b33…` |
| Source = deployed | **VERIFIED** | Deployed `index.html` (resolve/main, 13,396 B) == `deploy/hf-space/index.html` ignoring CRLF (`diff --strip-trailing-cr` clean). Files: `.gitattributes`, `README.md`, `index.html`, `style.css` |
| Artifact wiring | **VERIFIED** | `MODEL = "KRISHNAPURI/q-trust-crypto-detector"` (line 166, deployed == repo); transformers.js 3.7.2 from jsDelivr; `dtype:"q8"`, `device:"wasm"` → loads `onnx/model_quantized.onnx` (83,848,733 B, oid `424203ca…`); `THRESHOLD = 0.5` == canonical gate; `MAX_TOKENS = 256` == training `max_len` |
| Live inference | **NOT VERIFIED** | Browser pane is origin-bound to the local dev server (navigation to `*.hf.space` → `about:blank`, twice); sandbox curl to subdomain → 404 via proxy while Hub API says RUNNING. No classification result was observed. |

## No-upload claim (source-level)

`grep` of the deployed-equivalent source for `fetch(`, `XMLHttpRequest`,
`sendBeacon`, `WebSocket`, `POST` → **zero hits**. Inference path:
`pipeline()` downloads model files from HF at load; user code goes to
the local WASM classifier only. The no-upload property holds **by
construction in source**; runtime network capture was not possible
(NOT VERIFIED at wire level).

## Error path (source-level)

Load failure → catch sets error state with honest text ("quantized ONNX
model could not be loaded… no code is uploaded") and Scan stays
disabled until `ready`. Empty input → scan no-ops. These are code-read
facts, not exercised behaviors.

## What would close the gap (owner/user, 2 minutes)

Open https://huggingface.co/spaces/KRISHNAPURI/q-trust-scanner in any
browser, wait for "Model ready", scan `import hashlib; hashlib.md5(b'x')`
(expect crypto-detected) and a pandas read_csv snippet (expect
not-detected). Screenshot = live-inference VERIFIED.

Promotion rule honored: a RUNNING badge was never converted into
"inference verified".
