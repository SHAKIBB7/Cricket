/**
 * Live Cloud Sync & Telemetry header icon (TAIMUR, 2026-12-14).
 *
 * The plain status dot left of the moon/theme icon is replaced
 * by an outline cloud with circular sync arrows inside and a
 * small status dot at the top-right, in the same minimalist
 * outline style as the moon/profile header icons. Function is
 * unchanged: same button, same tap-to-open sync panel, same
 * state meaning — only the visual changed.
 *
 * Pins: icon presence in the compact header variant, the
 * state -> status-dot colour mapping (incl. held), arrows
 * rotating only while syncing, reduced-motion guard, and the
 * header button matching the moon/profile hit-area standard.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const { indicatorState } = vi.hoisted(() => ({
  indicatorState: {
    syncState: 'SYNCED' as string,
    heldCount: 0,
    isUpdateAvailable: false,
  },
}));

vi.mock('@/context/SyncContext', () => ({
  useSyncStatus: () => ({
    syncState: indicatorState.syncState,
    pendingCount: 0,
    failedCount: 0,
    heldCount: indicatorState.heldCount,
    lastSyncedAt: null,
    errorMessage: null,
    isOnline: true,
    isServerReachable: true,
    triggerSync: vi.fn(),
    storageEstimate: null,
    refreshStorage: vi.fn(),
    isOfflineReady: true,
    isUpdateAvailable: indicatorState.isUpdateAvailable,
    applyUpdate: vi.fn(),
    offlineSetup: { status: 'completed', isOfflineReady: true, progress: 100, message: null, error: null },
    retryOfflineSetup: vi.fn(),
  }),
}));

import { SyncIndicator, CloudSyncIcon, syncStatusDotClass } from '../components/common/SyncIndicator';

function renderCompact(): string {
  return renderToStaticMarkup(React.createElement(SyncIndicator, { variant: 'compact' }));
}

describe('Cloud sync header icon — state mapping', () => {
  it('maps every sync state to its status-dot colour', () => {
    expect(syncStatusDotClass('SYNCED')).toContain('bg-emerald-500');
    expect(syncStatusDotClass('SYNCING')).toContain('bg-blue-500');
    expect(syncStatusDotClass('PENDING')).toContain('bg-amber-500');
    expect(syncStatusDotClass('OFFLINE')).toContain('bg-amber-500');
    expect(syncStatusDotClass('ERROR')).toContain('bg-rose-500');
  });

  it('held ops downgrade a synced dot to amber; error/syncing outrank held', () => {
    expect(syncStatusDotClass('SYNCED', 2)).toContain('bg-amber-500');
    expect(syncStatusDotClass('ERROR', 2)).toContain('bg-rose-500');
    expect(syncStatusDotClass('SYNCING', 2)).toContain('bg-blue-500');
  });

  it('never uses signature gold (LIVE badges only)', () => {
    for (const state of ['OFFLINE', 'SYNCING', 'PENDING', 'SYNCED', 'ERROR'] as const) {
      expect(syncStatusDotClass(state, 1)).not.toMatch(/gold|yellow|#eab308/);
    }
  });
});

describe('Cloud sync header icon — rendering', () => {
  it('compact header variant renders the cloud icon with status dot, no plain dot', () => {
    indicatorState.syncState = 'SYNCED';
    indicatorState.heldCount = 0;
    const html = renderCompact();
    expect(html).toContain('data-testid="sync-indicator-toggle"');
    expect(html).toContain('data-testid="cloud-sync-icon"');
    expect(html).toContain('data-sync-state="SYNCED"');
    expect(html).toContain('data-testid="cloud-sync-status-dot"');
    expect(html).toContain('bg-emerald-500');
    // Outline cloud in the moon/profile stroke language.
    expect(html).toContain('viewBox="0 0 24 24"');
    expect(html).toContain('stroke="currentColor"');
    expect(html).toContain('stroke-width="2"');
  });

  it('error state shows the rose status dot (the old red dot meaning)', () => {
    indicatorState.syncState = 'ERROR';
    const html = renderCompact();
    expect(html).toContain('data-sync-state="ERROR"');
    expect(html).toContain('bg-rose-500');
  });

  it('arrows rotate only while syncing, with reduced-motion guard', () => {
    indicatorState.syncState = 'SYNCING';
    const syncing = renderCompact();
    expect(syncing).toContain('data-testid="cloud-sync-arrows"');
    expect(syncing).toContain('animate-spin');
    expect(syncing).toContain('motion-reduce:animate-none');

    indicatorState.syncState = 'SYNCED';
    const idle = renderCompact();
    expect(idle).toContain('data-testid="cloud-sync-arrows"');
    expect(idle).not.toContain('animate-spin');
  });

  it('header button matches moon/profile hit area and focus ring', () => {
    indicatorState.syncState = 'SYNCED';
    const html = renderCompact();
    expect(html).toContain('min-w-[40px]');
    expect(html).toContain('sm:min-w-[44px]');
    expect(html).toContain('min-h-[40px]');
    expect(html).toContain('sm:min-h-[44px]');
    expect(html).toContain('focus-visible:ring-emerald-500/40');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
  });

  it('standalone icon honours spinning + held props', () => {
    const html = renderToStaticMarkup(
      React.createElement(CloudSyncIcon, { state: 'SYNCED', heldCount: 3, spinning: false }),
    );
    expect(html).toContain('bg-amber-500');
    expect(html).not.toContain('animate-spin');
  });
});
