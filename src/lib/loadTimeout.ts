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
export const LOAD_TIMEOUT_MS = 10_000;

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
    timer = setTimeout(() => reject(new LoadTimeoutError(label, ms)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}
