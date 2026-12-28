import { anchorEvidenceHead } from "./evidence-anchor.js";

export interface EvidenceAnchorJobOptions {
  intervalMs?: number;
  anchor?: () => Promise<unknown>;
  onError?: (err: unknown) => void;
}

export interface EvidenceAnchorJob {
  stop(): void;
}

/**
 * Opt-in scheduled anchor writes (QT-59). Disabled unless the operator sets a
 * positive interval: automatic anchoring submits an on-chain transaction and
 * therefore requires explicit deployment authorization.
 */
export function evidenceAnchorIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.QTRUST_EVIDENCE_ANCHOR_INTERVAL_MS);
  if (!Number.isFinite(raw) || raw < 10_000) return 0;
  return Math.min(Math.floor(raw), 24 * 60 * 60 * 1000);
}

/** Start periodic anchor attempts; never overlap a still-running submission. */
export function startEvidenceAnchorJob(options: EvidenceAnchorJobOptions = {}): EvidenceAnchorJob {
  const intervalMs = options.intervalMs ?? evidenceAnchorIntervalMs();
  if (intervalMs <= 0) return { stop() {} };

  const anchor = options.anchor ?? (() => anchorEvidenceHead());
  const onError = options.onError ?? (() => undefined);
  let running = false;
  let timer: NodeJS.Timeout | null = null;

  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await anchor();
    } catch (err) {
      onError(err);
    } finally {
      running = false;
    }
  };

  timer = setInterval(() => {
    void tick();
  }, intervalMs);
  timer.unref?.();
  return {
    stop(): void {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
