/**
 * Bug Hunt 6 — Wave 6 pins.
 *
 *  - BH6-59: the native projects under android/ and ios/ were
 *    still Capacitor 6-generated while @capacitor/core 7.6.11 is
 *    installed. The template values a `cap sync` does NOT rewrite
 *    by itself are pinned here so a future template regression
 *    fails CI instead of failing TAIMUR's native build:
 *    iOS deployment target 14.0 (the Capacitor 7 podspec floor),
 *    Podfile platform 14.0, Android SDK 23/35/35, AGP 8.7.2 and
 *    Gradle 8.9 (the AGP 8.7.2 minimums).
 *  - BH6-57: a claim-holding co-scorer may publish/update the
 *    live document but can NEVER delete it (delete is
 *    owner-only in the rules), so their unpublish used to fail
 *    permission-denied forever and the D-H3 pending-delete queue
 *    retried it on every activity — the finished match stayed
 *    publicly "live" for hours. A permission-denied delete by a
 *    non-owner now retires the broadcast with one final
 *    'completed' snapshot; owner failures and failed fallbacks
 *    keep the pending retry.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

// ---------------------------------------------------------------------------
// BH6-59 — native template pins
// ---------------------------------------------------------------------------

describe('BH6-59 — native projects carry Capacitor 7 template values', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), 'utf-8');
  const occurrences = (s: string, sub: string) => s.split(sub).length - 1;

  it('iOS deployment target is 14.0 in every pbxproj configuration', () => {
    const pbxproj = read('../../ios/App/App.xcodeproj/project.pbxproj');
    expect(occurrences(pbxproj, 'IPHONEOS_DEPLOYMENT_TARGET = 14.0;')).toBe(4);
    expect(pbxproj).not.toContain('IPHONEOS_DEPLOYMENT_TARGET = 13.0');
  });

  it('the Podfile platform matches the Capacitor 7 floor', () => {
    const podfile = read('../../ios/App/Podfile');
    expect(podfile).toContain("platform :ios, '14.0'");
    expect(podfile).not.toContain("platform :ios, '13.0'");
  });

  it('Android SDK pins are 23 / 35 / 35 in variables.gradle', () => {
    const vars = read('../../android/variables.gradle');
    expect(vars).toContain('minSdkVersion = 23');
    expect(vars).toContain('compileSdkVersion = 35');
    expect(vars).toContain('targetSdkVersion = 35');
    expect(vars).not.toContain('minSdkVersion = 22');
    expect(vars).not.toContain('compileSdkVersion = 34');
    expect(vars).not.toContain('targetSdkVersion = 34');
  });

  it('the Android Gradle Plugin is 8.7.2', () => {
    const buildGradle = read('../../android/build.gradle');
    expect(buildGradle).toContain("classpath 'com.android.tools.build:gradle:8.7.2'");
    expect(buildGradle).not.toContain('com.android.tools.build:gradle:8.2.1');
  });

  it('the Gradle wrapper is 8.9 (the AGP 8.7.2 minimum)', () => {
    const wrapper = read('../../android/gradle/wrapper/gradle-wrapper.properties');
    expect(wrapper).toContain('gradle-8.9-all.zip');
    expect(wrapper).not.toContain('gradle-8.2.1');
  });
});

// ---------------------------------------------------------------------------
// BH6-57 — co-scorer unpublish fallback
// ---------------------------------------------------------------------------

const fsMock = vi.hoisted(() => ({
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
  getDoc: vi.fn(),
}));

const authMock = vi.hoisted(() => ({
  currentUser: { uid: 'scorer-2' } as { uid: string } | null,
}));

vi.mock('firebase/firestore', () => ({
  doc: vi.fn((_db: any, col: string, id: string) => ({ col, id })),
  setDoc: fsMock.setDoc,
  updateDoc: fsMock.updateDoc,
  deleteDoc: fsMock.deleteDoc,
  getDoc: fsMock.getDoc,
}));

vi.mock('../infrastructure/auth/firebase', () => ({
  firestore: { isMock: true },
  checkFirebaseConfigured: vi.fn().mockReturnValue(true),
  auth: authMock,
}));

function stubWindow() {
  const store = new Map<string, string>();
  const shim = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
  vi.stubGlobal('window', { localStorage: shim, addEventListener: vi.fn() });
  vi.stubGlobal('localStorage', shim);
  return shim;
}

const permissionDenied = () =>
  Object.assign(new Error('Missing or insufficient permissions.'), {
    code: 'permission-denied',
  });

const snapshot = (matchId: string) =>
  ({
    schemaVersion: 1,
    matchId,
    status: 'live',
    teamA: 'Alpha',
    teamB: 'Beta',
    tournamentName: null,
    venue: null,
    formatLabel: 'T20',
    tossText: null,
    innings: [],
    current: null,
    statusLine: 'Alpha batting',
    resultText: null,
    startedAt: '2026-12-05T00:00:00.000Z',
  }) as any;

async function loadService() {
  vi.resetModules();
  return import('../infrastructure/live/LivePublishService');
}

/** Let fire-and-forget flushes settle (same pattern as the D-H3 pin). */
async function settle() {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

const queuedDeleteIds = () => {
  const raw = window.localStorage.getItem('csp:livePendingDeletes');
  return raw ? JSON.parse(raw).map((d: any) => d.matchId) : [];
};

beforeEach(() => {
  fsMock.setDoc.mockReset().mockResolvedValue(undefined);
  fsMock.updateDoc.mockReset().mockResolvedValue(undefined);
  fsMock.deleteDoc.mockReset();
  fsMock.getDoc.mockReset().mockResolvedValue({ exists: () => true });
  authMock.currentUser = { uid: 'scorer-2' };
  stubWindow();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('BH6-57 — a claim-holding co-scorer can retire a broadcast', () => {
  it('(a) denied delete → one final completed snapshot, state cleared, no retry loop', async () => {
    const svc = await loadService();
    // The co-scorer (signed in as scorer-2) broadcasts the owner's
    // match — publishLiveMatch is stamped with the OWNER's uid,
    // exactly as the score screen calls it for a claim holder.
    svc.publishLiveMatch('owner-1', snapshot('m-claim'));
    await settle();
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);

    fsMock.deleteDoc.mockRejectedValue(permissionDenied());
    await svc.unpublishLiveMatch('m-claim');

    // The delete was attempted once and denied; the fallback then
    // published ONE final snapshot: same document, owner field
    // unchanged, status retired to 'completed'.
    expect(fsMock.deleteDoc).toHaveBeenCalledTimes(1);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(2);
    const finalDoc = fsMock.setDoc.mock.calls[1][1] as any;
    expect(finalDoc.matchId).toBe('m-claim');
    expect(finalDoc.ownerUid).toBe('owner-1');
    expect(finalDoc.status).toBe('completed');

    // Local state cleared exactly as after a successful delete:
    // nothing sits in the persistent pending-delete queue…
    expect(queuedDeleteIds()).toEqual([]);
    // …and later activity never retries the impossible delete.
    svc.publishLiveMatch('owner-1', snapshot('m-other'));
    await settle();
    expect(fsMock.deleteDoc).toHaveBeenCalledTimes(1);
  });

  it('(b) owner + denied delete → no fallback write, pending retry preserved', async () => {
    authMock.currentUser = { uid: 'owner-1' };
    const svc = await loadService();
    svc.publishLiveMatch('owner-1', snapshot('m-owner'));
    await settle();
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);

    fsMock.deleteDoc.mockRejectedValue(permissionDenied());
    await svc.unpublishLiveMatch('m-owner');

    // The owner gets NO completed-stamp fallback (their delete is
    // legitimate and may succeed later): no second write of any
    // kind, and the delete stays queued for retry.
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    expect(fsMock.updateDoc).not.toHaveBeenCalled();
    expect(queuedDeleteIds()).toEqual(['m-owner']);

    // The preserved retry really drains once the backend heals.
    fsMock.deleteDoc.mockResolvedValue(undefined);
    svc.publishLiveMatch('owner-1', snapshot('m-other'));
    await settle();
    expect(fsMock.deleteDoc).toHaveBeenCalledTimes(2);
    expect(queuedDeleteIds()).toEqual([]);
  });

  it('(c) claim-holder + denied delete + denied fallback → state NOT cleared', async () => {
    const svc = await loadService();
    svc.publishLiveMatch('owner-1', snapshot('m-stuck'));
    await settle();
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);

    // The fallback write is denied too (e.g. the claim was handed
    // to another scorer mid-match): the service must not clear
    // state on a guess — the pending delete stays queued.
    fsMock.setDoc.mockRejectedValue(permissionDenied());
    fsMock.deleteDoc.mockRejectedValue(permissionDenied());
    await svc.unpublishLiveMatch('m-stuck');

    expect(fsMock.setDoc).toHaveBeenCalledTimes(2); // the fallback WAS attempted
    expect(queuedDeleteIds()).toEqual(['m-stuck']);

    // And the kept retry is live: once deletes heal, the next
    // activity drains it.
    fsMock.deleteDoc.mockResolvedValue(undefined);
    svc.publishLiveMatch('owner-1', snapshot('m-other'));
    await settle();
    expect(fsMock.deleteDoc).toHaveBeenCalledTimes(2);
    expect(queuedDeleteIds()).toEqual([]);
  });
});
