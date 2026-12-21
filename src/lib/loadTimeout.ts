/**
 * Load timeout guard (2026-12-21 tournament skeleton bug).
 *
 * A list page whose data promise never settles — a dynamic
 * import chunk hanging on a stale service worker, or a Dexie
 * open blocked by another tab — left the loading skeleton on
 * screen forever: try/catch/finally cannot help a promise that
 * neither resolves nor rejects. Racing the load against a
 * generous timeout turns that silent hang into the page's
 * existing error state with a working Retry.
 */
export const LOAD_TIMEOUT_MS = 8_000;

export class LoadTimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} did not finish within ${ms}ms`);
    this.name = 'LoadTimeoutError';
  }
}

export function withLoadTimeout<T>(
  promise: Promise<T>,
  label: string,
  ms: number = LOAD_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new LoadTimeoutError(label, ms);
      reportLoadTimeout(err, label);
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export function isLoadTimeoutError(err: unknown): err is LoadTimeoutError {
  return err instanceof LoadTimeoutError;
}

/**
 * Report a load timeout to Sentry (dynamic import so the
 * monitoring chunk only loads when a timeout actually fires).
 * Fire-and-forget; monitoring must never break the page.
 */
export function reportLoadTimeout(err: LoadTimeoutError, label: string): void {
  try {
    void import('@/infrastructure/monitoring/sentryClient')
      .then((m) => m.captureClientError(err, `load-timeout:${label}`))
      .catch(() => {});
  } catch {
    /* inert */
  }
}
