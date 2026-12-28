/**
 * QT-82: minimal allowlisted environment for child interpreters/analyzers.
 *
 * The backend process holds every production secret (deployer key, database
 * URL, API keys, JWT/KMS/webhook secrets). A parser or model subprocess must
 * not inherit any of them: a parser exploit or debug dump would otherwise
 * expose the whole environment. Only variables the child genuinely needs
 * (runtime/locale/temp directories, GPU selection and an explicit per-caller
 * allowlist) are forwarded.
 */

const BASE_ENV_KEYS = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LANGUAGE",
  "TZ",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "LD_LIBRARY_PATH",
  "DYLD_LIBRARY_PATH",
  "CUDA_VISIBLE_DEVICES",
  "CUDA_HOME",
  "NVIDIA_VISIBLE_DEVICES",
] as const;

// Defence in depth: even if a caller mistakes a secret-bearing name for safe
// configuration, it is never forwarded to a child process.
const FORBIDDEN_FORWARD_KEY =
  /(secret|password|passwd|token|credential|private[-_]?key|api[-_]?key|database_url|redis_url)/i;

export interface SubprocessEnvOptions {
  /** Explicit, safe keys this specific child needs (for example model paths). */
  forward?: readonly string[];
  /** Values the backend chooses for the child (never taken from process.env). */
  set?: Record<string, string>;
}

export function subprocessEnv(options: SubprocessEnvOptions = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of BASE_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  for (const key of options.forward ?? []) {
    if (FORBIDDEN_FORWARD_KEY.test(key)) continue;
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  // Children always speak UTF-8 JSON, regardless of the host locale.
  env.PYTHONIOENCODING = "utf-8";
  env.PYTHONUTF8 = "1";
  for (const [key, value] of Object.entries(options.set ?? {})) {
    env[key] = value;
  }
  return env;
}
