import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  withLoadTimeout,
  LoadTimeoutError,
  LOAD_TIMEOUT_MS,
} from '../lib/loadTimeout';

/**
 * 2026-12-21: Tournament page stuck on the loading skeleton on
 * TAIMUR's phone. The load's try/catch/finally cannot end the
 * loading state when the underlying promise never settles
 * (hanging dynamic-import chunk on a stale SW, blocked Dexie
 * open). The load now races a timeout into the error+Retry
 * state, and a chunk-skew failure reloads into the fresh shell.
 */
describe('withLoadTimeout', () => {
  afterEach(() => vi.useRealTimers());

  it('resolves with the value when the load finishes in time', async () => {
    await expect(withLoadTimeout(Promise.resolve(42), 'x', 1000)).resolves.toBe(42);
  });

  it('rejects with LoadTimeoutError when the load never settles', async () => {
    vi.useFakeTimers();
    const hung = new Promise<never>(() => {});
    const raced = withLoadTimeout(hung, 'Tournaments load', 5000);
    const assertion = expect(raced).rejects.toBeInstanceOf(LoadTimeoutError);
    await vi.advanceTimersByTimeAsync(5000);
    await assertion;
  });

  it('propagates the original rejection', async () => {
    const boom = new Error('dexie gone');
    await expect(withLoadTimeout(Promise.reject(boom), 'x', 1000)).rejects.toBe(boom);
  });

  it('default timeout is generous for slow phones', () => {
    expect(LOAD_TIMEOUT_MS).toBeGreaterThanOrEqual(8000);
  });
});

describe('tournaments page load guard (source pin)', () => {
  const src = readFileSync(
    join(process.cwd(), 'src/app/tournaments/page.tsx'),
    'utf8',
  );

  it('races the load against the timeout', () => {
    expect(src).toContain('withLoadTimeout(');
    expect(src).toContain("'Tournaments load'");
  });

  it('chunk-skew failures attempt recovery instead of only erroring', () => {
    expect(src).toContain('attemptChunkRecovery(err)');
  });
});

describe('skeleton fail-safe (deep fix 2026-12-21)', () => {
  it('useLoadReveal caps skeleton duration', () => {
    const src = readFileSync(join(process.cwd(), 'src/hooks/useLoadReveal.ts'), 'utf8');
    expect(src).toContain('SKELETON_MAX_MS');
    expect(src).toContain('setSpent(true), SKELETON_MAX_MS');
  });
  it.each([
    ['src/app/teams/page.tsx', 'Teams load'],
    ['src/app/players/page.tsx', 'Players load'],
    ['src/app/matches/history/page.tsx', 'History load'],
    ['src/app/profile/page.tsx', 'Profile load'],
  ])('%s races its load against the timeout', (file, label) => {
    const src = readFileSync(join(process.cwd(), file), 'utf8');
    expect(src).toContain('withLoadTimeout(');
    expect(src).toContain(label);
  });
  it('timeout reports to Sentry via dynamic import', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/loadTimeout.ts'), 'utf8');
    expect(src).toContain('reportLoadTimeout');
    expect(src).toContain('captureClientError');
  });
});
