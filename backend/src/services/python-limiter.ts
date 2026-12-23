/**
 * QT-21: global concurrency limiter for Python subprocess work.
 *
 * Scan / assurance / GPU bridge requests previously spawned one Python
 * process per request with no cap — a burst could exhaust CPU and memory.
 * All Python spawn paths acquire a slot here; when the active count is at
 * the configured limit, callers wait in a bounded FIFO queue. If the queue
 * is full or the wait times out, the caller gets PythonSaturatedError, which
 * routes map to HTTP 503 + Retry-After.
 */

export class PythonSaturatedError extends Error {
  readonly statusCode = 503;
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super("Python worker pool is saturated — retry shortly");
    this.name = "PythonSaturatedError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function envInt(name: string, fallback: number, min: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.floor(raw));
}

function maxConcurrency(): number {
  return envInt("QTRUST_PYTHON_MAX_CONCURRENCY", 4, 1);
}
function maxQueue(): number {
  return envInt("QTRUST_PYTHON_MAX_QUEUE", 32, 0);
}
function maxWaitMs(): number {
  return envInt("QTRUST_PYTHON_QUEUE_MAX_WAIT_MS", 30_000, 0);
}

interface Waiter {
  resolve: () => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

let active = 0;
const queue: Waiter[] = [];

function release(): void {
  const next = queue.shift();
  if (next) {
    clearTimeout(next.timer);
    // Slot passes directly to the next waiter; `active` is unchanged.
    next.resolve();
  } else {
    active -= 1;
  }
}

export interface PythonPoolStats {
  active: number;
  queued: number;
  limit: number;
}

export function pythonPoolStats(): PythonPoolStats {
  return { active, queued: queue.length, limit: maxConcurrency() };
}

/** Run `fn` while holding a Python-worker slot. */
export async function withPythonSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active < maxConcurrency()) {
    active += 1;
  } else {
    if (queue.length >= maxQueue()) {
      throw new PythonSaturatedError(5);
    }
    await new Promise<void>((resolve, reject) => {
      const waitMs = maxWaitMs();
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const idx = queue.indexOf(waiter);
          if (idx >= 0) queue.splice(idx, 1);
          const retryAfter = Math.max(1, Math.ceil(waitMs / 1000));
          reject(new PythonSaturatedError(retryAfter));
        }, waitMs),
      };
      queue.push(waiter);
    });
  }
  try {
    return await fn();
  } finally {
    release();
  }
}

/** Test seam: clear counters/queue between tests. */
export function resetPythonLimiterForTests(): void {
  for (const w of queue.splice(0)) {
    clearTimeout(w.timer);
    w.reject(new PythonSaturatedError(1));
  }
  active = 0;
}
