// @vitest-environment jsdom
/**
 * Bug Hunt 3 (2026-11-28) — DATA & SYNC fixes, part 4: UI surfaces.
 *
 *  - D3-9: SyncConflictsSection must surface a failed SyncEngine
 *    lazy load instead of swallowing it — the initial load
 *    failure used to render as "no conflicts" (section absent),
 *    and a Resolve failure left the confirm dialog armed with no
 *    feedback. Both now surface an error; Resolve also disarms
 *    the dialog.
 *  - D3-8: the profile page's sync subscription retries after a
 *    failed chunk load (source pin — the page is too heavy to
 *    mount here; the retry wiring is structural).
 *  - D3-10: Clear Database wipes in one Dexie transaction with
 *    the outbox cleared first and the tombstone stamped after
 *    the commit (source pin, complementing the updated D-9 pin
 *    in bughunt-data-fixes.test.ts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { LanguageProvider } from '../context/LanguageContext';
import { SyncConflictsSection } from '../components/profile/SyncConflictsSection';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const loaderState = vi.hoisted(() => ({
  mode: 'reject' as 'reject' | 'ok',
  resolveResult: 'reject' as 'reject' | 'ok',
}));

vi.mock('../infrastructure/sync/loadSyncEngine', () => ({
  loadSyncEngine: vi.fn(async () => {
    if (loaderState.mode === 'reject') {
      throw new Error('chunk load failed');
    }
    return {
      listConflicts: vi.fn(async () => [
        {
          branchId: 't1_local_conflict_999',
          primaryId: 't1',
          entityType: 'team',
          name: 'My XI',
          updatedAt: '2026-11-28T00:00:00.000Z',
        },
      ]),
      resolveConflict: vi.fn(async () => {
        if (loaderState.resolveResult === 'reject') {
          throw new Error('chunk load failed');
        }
        return true;
      }),
    };
  }),
}));

async function renderSection(onNotify: (m: any) => void) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <LanguageProvider>
        <SyncConflictsSection onNotify={onNotify} />
      </LanguageProvider>,
    );
  });
  // Let the lazy-load promise settle into state.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return { container, root };
}

beforeEach(() => {
  loaderState.mode = 'reject';
  loaderState.resolveResult = 'reject';
  document.body.innerHTML = '';
});

afterEach(() => {
  // Portal content (the modal) is removed by React on unmount;
  // clearing body directly can race it, so only clear if no
  // portal nodes remain attached.
  try {
    document.body.innerHTML = '';
  } catch {
    // A portal teardown raced the clear — harmless in tests.
  }
});

describe('D3-9 — SyncConflictsSection surfaces lazy-load failures', () => {
  it('an initial load failure renders a retry card, not a silent "no conflicts"', async () => {
    const onNotify = vi.fn();
    const { container, root } = await renderSection(onNotify);

    expect(container.innerHTML).toContain('sync-conflicts-load-error');
    expect(container.innerHTML).toContain('sync-conflicts-retry');

    await act(async () => {
      root.unmount();
    });
  });

  it('a failed Resolve notifies an error and disarms the confirm dialog', async () => {
    loaderState.mode = 'ok';
    loaderState.resolveResult = 'reject';
    const onNotify = vi.fn();
    const { container, root } = await renderSection(onNotify);

    // The conflict row renders; arm the confirm dialog.
    const keepLocal = container.querySelector(
      '[data-testid="sync-conflict-keep-local-t1"]',
    ) as HTMLButtonElement | null;
    expect(keepLocal).toBeTruthy();
    await act(async () => {
      keepLocal!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    // Confirm in the dialog (the button labelled "Keep my version"
    // that is NOT the row button).
    const confirmButtons = Array.from(document.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === 'Keep my version' && b !== keepLocal,
    );
    expect(confirmButtons.length).toBeGreaterThan(0);
    await act(async () => {
      (confirmButtons[0] as HTMLButtonElement).click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    // The failure is surfaced through the page's notify channel…
    expect(onNotify).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error' }),
    );
    // …and the dialog is disarmed: after the modal's exit
    // animation settles, its title is gone from the document.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(document.body.textContent).not.toContain('Resolve conflict');

    await act(async () => {
      root.unmount();
    });
  });
});

describe('D3-8 / D3-10 — profile page source pins', () => {
  const page = fs.readFileSync(
    path.resolve(__dirname, '../app/profile/page.tsx'),
    'utf8',
  );

  it('D3-8: the sync subscription is retried on the online event after a failed load', () => {
    expect(page).toContain('attemptSyncSubscribe');
    expect(page).toContain('syncSubscribeFailed');
    // The online handler re-attempts the subscribe when a prior
    // attempt failed.
    const onlineHandler = page.slice(page.indexOf('const handleOnline'));
    expect(onlineHandler.slice(0, 200)).toContain('attemptSyncSubscribe');
  });

  it('D3-10: Clear Database wipes inside one transaction, outbox first, tombstone after', () => {
    // Wave Y1 (audit #25) pin move: the wipe body was extracted
    // verbatim into LocalDatabaseWipe.ts (the page's
    // handleClearDatabase delegates to it) so the account
    // deletion flow reuses the identical wipe. The ordering
    // invariants below are unchanged; they are pinned against
    // the implementation's new home.
    expect(page).toContain('wipeLocalDatabase');
    const wipeSource = fs.readFileSync(
      path.resolve(__dirname, '../infrastructure/storage/LocalDatabaseWipe.ts'),
      'utf8',
    );
    const clearFn = wipeSource.slice(wipeSource.indexOf('export async function wipeLocalDatabase'));
    expect(clearFn).toContain('await db.transaction(');
    const queueClearAt = clearFn.indexOf('await db.sync_queue.clear()');
    const matchesClearAt = clearFn.indexOf('await db.matches.clear()');
    const markerAt = clearFn.indexOf("localStorage.setItem('csp_db_cleared_at'");
    expect(queueClearAt).toBeGreaterThan(-1);
    expect(matchesClearAt).toBeGreaterThan(queueClearAt);
    expect(markerAt).toBeGreaterThan(matchesClearAt);
  });
});
