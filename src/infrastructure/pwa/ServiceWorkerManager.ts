/**
 * ServiceWorkerManager
 * 
 * Manages service worker registration, background sync triggers, offline readiness,
 * and safe update lifecycles preventing active match interruption.
 */

import { StorageManagerService } from '../storage/StorageManagerService';
import { isEmbeddedWebView } from '../../lib/platform';

export interface ServiceWorkerState {
  isRegistered: boolean;
  isOfflineReady: boolean;
  isUpdateAvailable: boolean;
  registration: ServiceWorkerRegistration | null;
}

type SWStateListener = (state: ServiceWorkerState) => void;

export class ServiceWorkerManager {
  /**
   * P3-C1: fallback cache names used only when no app cache exists
   * yet (SW not yet active). These MUST match the cache names
   * public/sw.js derives from its CACHE_VERSION — sw.js is a
   * static file and cannot import this constant, so bump both
   * places together when the SW cache version changes.
   */
  private static readonly FALLBACK_RUNTIME_CACHE = 'cric-scorer-runtime-v2.3.100';
  private static readonly FALLBACK_SHELL_CACHE = 'cric-scorer-shell-v2.3.100';

  /**
   * Phase 5.2b (performance trims): chunk families kept OUT of the
   * offline warm set. The Phase 5.2a baseline found ~350–400 KB gz
   * of first-visit background transfer was the on-demand feature
   * stacks — the PDF/export chain (jsPDF + jspdf-autotable +
   * html2canvas) and the Lottie celebration player + animation
   * data — which lazy-load at runtime on first actual use and are
   * opened by a minority of sessions. Warming them on every first
   * visit bought nothing for the core offline promise (shell +
   * main routes stay warmed), so warmRouteAssets skips any asset
   * whose chunk id is listed here.
   *
   * Identification follows the baseline: chunk CONTENT in the
   * build output (signature scan), pinned here as a named list of
   * webpack chunk ids — the filename segment before the first '-'
   * or '.' (e.g. '9269' in '9269.<hash>.js'). Deliberately NOT a
   * pattern over hashes: if a future build re-ids a chunk, the
   * phase5-perf-trims pin fails loudly instead of silently
   * warming (or starving) the wrong chunk. Small shared chunks
   * that merely MENTION these libraries (route entry chunks,
   * shared vendor) are NOT listed — they are load-bearing for
   * offline route rendering and stay warmed.
   */
  private static readonly WARM_EXCLUDED_CHUNK_IDS: ReadonlySet<string> = new Set([
    // PDF/export stack (content-identified, Phase 5.2a §1c):
    '9269', // jsPDF (full)
    '164f4fb6', // jsPDF + html2canvas
    'ad2866b8', // html2canvas
    '3818', // ScorecardPdfGenerator module
    '6994', // jspdf-autotable chain
    // Lottie celebration stack (content-identified, Phase 5.2a §1c):
    '306', // lottie player
    '3316', // lottie data
    '6951', // lottie data
    'dc112a36', // lottie-web (full player)
  ]);

  /**
   * Test seam (Phase 5.2b): is this asset URL one of the on-demand
   * chunk families excluded from the offline warm set? Matches on
   * the webpack chunk id — the filename's leading segment — never
   * on the content hash.
   */
  static isWarmExcludedAsset(url: string): boolean {
    const file = url.split('/').pop() ?? '';
    const chunkId = file.split(/[-.]/)[0];
    return this.WARM_EXCLUDED_CHUNK_IDS.has(chunkId);
  }

  private static registration: ServiceWorkerRegistration | null = null;
  private static isOfflineReady = false;
  private static isUpdateAvailable = false;
  private static listeners: Set<SWStateListener> = new Set();
  private static hasInitialized = false;
  private static updateCheckInstalled = false;

  static init(): void {
    if (typeof window === 'undefined' || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }

    if (this.hasInitialized) return;
    this.hasInitialized = true;

    // Capacitor Phase 2 gating: inside a native/embedded wrapper
    // the PWA service worker must NEVER register — app updates
    // there arrive as new native builds, and the SW's cache
    // management (version purge + update flow) would fight them.
    // Detection runs here, inside the effect-driven init path —
    // never during render (hydration rule). On the open web
    // isEmbeddedWebView() is false and nothing changes.
    if (isEmbeddedWebView()) {
      return;
    }

    // In development mode, unregister any active service worker and clear caches
    // to prevent stale HTML/JS chunk caching conflicts and Next.js hydration errors
    if (process.env.NODE_ENV === 'development') {
      navigator.serviceWorker.getRegistrations().then((registrations) => {
        for (const registration of registrations) {
          registration.unregister();
        }
      });
      if (typeof caches !== 'undefined') {
        caches.keys().then((keys) => {
          for (const key of keys) {
            caches.delete(key);
          }
        });
      }
      return;
    }

    // Request persistent browser storage early
    StorageManagerService.requestPersistence().catch(() => {});

    // Register after page load for best initial rendering performance
    if (document.readyState === 'complete') {
      this.registerServiceWorker();
    } else {
      window.addEventListener('load', () => this.registerServiceWorker());
    }
  }

  private static async registerServiceWorker(): Promise<void> {
    // Same wrapper gate as init(), repeated at the registration
    // seam so no future caller can register inside a wrapper.
    if (isEmbeddedWebView()) {
      return;
    }
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      this.registration = reg;

      // Check if already controlling and active
      if (reg.active && navigator.serviceWorker.controller) {
        this.isOfflineReady = true;
        this.notify();
      }

      // Check for waiting worker (update available)
      if (reg.waiting) {
        this.isUpdateAvailable = true;
        this.notify();
      }

      // Listen for updates
      reg.addEventListener('updatefound', () => {
        const installingWorker = reg.installing;
        if (!installingWorker) return;

        installingWorker.addEventListener('statechange', () => {
          if (installingWorker.state === 'installed') {
            if (navigator.serviceWorker.controller) {
              // New update is installed and waiting
              this.isUpdateAvailable = true;
              this.notify();
            } else {
              // Pre-cache finished for the first time -> App is offline ready!
              this.isOfflineReady = true;
              this.notify();
            }
          }
        });
      });

      // F: proactive update checks. A long-lived PWA session
      // (scorer keeps the app open all day) never re-checked
      // for a new SW after registration. Check when the app
      // returns to the foreground and hourly; applying stays
      // user-confirmed via the existing update flow — never
      // auto-apply mid-scoring.
      if (!this.updateCheckInstalled) {
        this.updateCheckInstalled = true;
        const checkForUpdate = () => {
          this.registration?.update().catch(() => undefined);
        };
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') checkForUpdate();
        });
        setInterval(checkForUpdate, 60 * 60 * 1000);
      }

      // Listen for messages from Service Worker
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data?.type === 'CRIC_SW_ACTIVATED') {
          this.isOfflineReady = true;
          this.notify();
        }
      });

      // Register for background sync where supported (Chrome, Edge, Android)
      if ('sync' in reg) {
        try {
          await (reg as unknown as { sync: { register: (tag: string) => Promise<void> } }).sync.register('cric-sync-queue');
        } catch {
          // Non-critical: foreground sync will handle it
        }
      }
    } catch (err) {
      console.warn('ServiceWorkerManager: Registration failed', err);
    }
  }

  /**
   * Subscribes to service worker state updates.
   */
  static subscribe(listener: SWStateListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  static setOfflineReady(ready: boolean): void {
    this.isOfflineReady = ready;
    this.notify();
  }

  /**
   * Verifies that essential offline resources are present in Cache Storage.
   */
  static async verifyCachesReady(): Promise<{ verified: boolean; cachedCount: number; total: number; missing: string[] }> {
    if (typeof window === 'undefined' || typeof caches === 'undefined') {
      return { verified: false, cachedCount: 0, total: 0, missing: ['caches_unsupported'] };
    }

    try {
      const cacheNames = await caches.keys();
      if (cacheNames.length === 0) {
        return { verified: false, cachedCount: 0, total: 0, missing: ['cache_not_found'] };
      }
      // Offline Phase 1: warmed routes live in the runtime cache,
      // precached shell in the shell cache — match across ALL
      // caches (same lookup the SW fetch handler uses).
      const essentialUrls = [
        '/',
        '/offline',
        '/matches',
        '/matches/new',
        '/matches/opening-players',
        '/matches/history',
        '/history',
        '/grounds',
        '/tournaments',
        '/tournaments/_',
        '/teams',
        '/players',
        '/players/_',
        '/profile',
        '/settings',
        '/help',
        '/analytics',
        '/live/tournaments',
        '/live/_',
        '/live/_/umpire',
        '/live/tournament/_',
        '/matches/center/_',
        '/matches/join/_',
        '/matches/score/_',
        '/matches/summary/_',
        '/manifest.json',
      ];

      const results = await Promise.all(
        essentialUrls.map(async (url) => {
          const match = await caches.match(url);
          return { url, cached: !!match };
        })
      );

      const missing = results.filter((r) => !r.cached).map((r) => r.url);
      const verified = missing.length === 0;

      if (verified) {
        this.isOfflineReady = true;
        this.notify();
      }

      return {
        verified,
        cachedCount: results.length - missing.length,
        total: results.length,
        missing,
      };
    } catch (err) {
      console.warn('ServiceWorkerManager: verifyCachesReady failed', err);
      return { verified: false, cachedCount: 0, total: 0, missing: [String(err)] };
    }
  }

  /**
   * Warm-caches an array of URLs into Cache Storage.
   */
  static async warmResources(urls: string[]): Promise<void> {
    if (typeof window === 'undefined' || typeof caches === 'undefined') return;
    try {
      const cacheNames = await caches.keys();
      const targetCacheName = cacheNames.find((n) => n.includes('runtime') || n.includes('shell')) || this.FALLBACK_RUNTIME_CACHE;
      const cache = await caches.open(targetCacheName);

      await Promise.allSettled(
        urls.map(async (url) => {
          try {
            const res = await fetch(url, { credentials: 'same-origin' });
            if (res.ok) {
              await cache.put(url, res.redirected ? new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers }) : res); // Safari: never cache redirected docs (2026-12-21)
            }
          } catch (err) {
            // One bad URL must not fail the batch, but a silent swallow
            // hid offline-warming failures entirely (Ultimate audit F7).
            console.warn('ServiceWorkerManager: warmResources failed for', url, err);
          }
        })
      );
    } catch (err) {
      console.warn('ServiceWorkerManager: warmResources failed', err);
    }
  }

  /**
   * Warm-caches the JS/CSS assets each route's document references.
   *
   * Why this exists (Phase 15 finding): warmResources() caches route
   * DOCUMENTS, and the SW precaches them too — but a document alone cannot
   * render offline. The App Router needs the route's page chunk
   * (/_next/static/chunks/app/<route>/page-*.js) to boot; a route the user
   * never visited online (and no nav link prefetches — e.g. /offline
   * itself) had no chunk in any cache, so a cold offline navigation to it
   * rendered the app layout around an empty content area. Caching every
   * asset a route's HTML references while online fixes those navigations.
   */
  /**
   * Wave P (audit #27): the Network Information API's verdict on
   * whether cross-route warming should be skipped. True only when
   * the browser EXPLICITLY reports a data-saver preference or a
   * slow effective connection (slow-2g / 2g / 3g). When the API is
   * unavailable (Safari, older browsers) this returns false and
   * warming proceeds exactly as before — absence of information
   * must never cost offline readiness.
   */
  static isMeteredOrSlowConnection(): boolean {
    if (typeof navigator === 'undefined') return false;
    const conn = (
      navigator as Navigator & {
        connection?: { saveData?: boolean; effectiveType?: string };
      }
    ).connection;
    if (!conn) return false;
    if (conn.saveData === true) return true;
    return (
      conn.effectiveType === 'slow-2g' ||
      conn.effectiveType === '2g' ||
      conn.effectiveType === '3g'
    );
  }

  static async warmRouteAssets(routes: string[]): Promise<void> {
    if (typeof window === 'undefined' || typeof caches === 'undefined') return;
    // Wave P (audit #27 — mobile-data diet): on a metered or slow
    // connection the cross-route warm pass (~800 KB of background
    // transfer on a first visit) is skipped entirely. The CURRENT
    // route's own assets are unaffected — they arrive with the
    // document the user actually opened — and the SW precache of
    // the shell is a separate path. Offline readiness for other
    // routes simply defers to the first visit on a better
    // connection (setup re-runs per app start).
    if (this.isMeteredOrSlowConnection()) return;
    try {
      const assetUrls = new Set<string>();
      await Promise.allSettled(
        routes.map(async (route) => {
          try {
            const res = await fetch(route, { credentials: 'same-origin' });
            if (!res.ok) return;
            const html = await res.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            doc
              .querySelectorAll('script[src*="/_next/static/"], link[href*="/_next/static/"]')
              .forEach((el) => {
                const url = el.getAttribute('src') || el.getAttribute('href');
                if (url) assetUrls.add(url);
              });
          } catch (err) {
            console.warn('ServiceWorkerManager: warmRouteAssets could not read route', route, err);
          }
        })
      );

      // Store each asset DIRECTLY via the Cache Storage API. Relying on the
      // SW's cache-first fetch handler to store them (plain fetch) races
      // with SW activation: on a first-ever load the page is not yet
      // controlled when setup runs, its fetches bypass the SW entirely, and
      // nothing is stored — verified in Phase 15 browser tests (desktop won
      // the race, mobile lost it). caches.match() in the SW searches every
      // cache, so writing into the same cache warmResources() uses (runtime
      // if present, else the shell cache — both are on the SW's keep-list)
      // makes the chunks available to offline navigations deterministically.
      const cacheNames = await caches.keys();
      const targetCacheName =
        cacheNames.find((n) => n.includes('runtime')) ||
        cacheNames.find((n) => n.includes('shell')) ||
        this.FALLBACK_SHELL_CACHE;
      const cache = await caches.open(targetCacheName);

      // Phase 5.2b: the on-demand PDF/export and Lottie chunk
      // families are not warmed — they fetch on first actual use
      // (they already lazy-load at runtime). Core route assets —
      // the shell and every main route's entry graph — are
      // unaffected, so offline readiness survives intact.
      const warmUrls = [...assetUrls].filter((url) => !this.isWarmExcludedAsset(url));

      await Promise.allSettled(
        warmUrls.map(async (url) => {
          try {
            if (await caches.match(url)) return; // already stored somewhere
            const res = await fetch(url, { credentials: 'same-origin' });
            if (res.ok) {
              await cache.put(url, res.redirected ? new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers }) : res); // Safari: never cache redirected docs (2026-12-21)
            }
          } catch (err) {
            console.warn('ServiceWorkerManager: warmRouteAssets failed for', url, err);
          }
        })
      );
    } catch (err) {
      console.warn('ServiceWorkerManager: warmRouteAssets failed', err);
    }
  }

  /**
   * Offline Phase 3: persist every already-loaded _next/static
   * asset into Cache Storage. Lazy chunks fetched before the SW
   * controlled the page bypass the SW fetch handler, so merely
   * dynamic-importing the PDF stack would not guarantee it is
   * cached for airplane mode. Reading performance resource
   * entries after the import and cache.put-ing each asset makes
   * the offline PDF stack deterministic (Phase 15 lesson).
   */
  static async cacheLoadedStaticAssets(): Promise<number> {
    if (typeof window === 'undefined' || typeof caches === 'undefined') return 0;
    if (this.isMeteredOrSlowConnection()) return 0;
    try {
      const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      const urls = [...new Set(entries.map((e) => e.name).filter((u) => u.includes('/_next/static/')))];
      const cacheNames = await caches.keys();
      const target =
        cacheNames.find((n) => n.includes('static')) ||
        cacheNames.find((n) => n.includes('runtime')) ||
        this.FALLBACK_RUNTIME_CACHE;
      const cache = await caches.open(target);
      let stored = 0;
      await Promise.allSettled(
        urls.map(async (url) => {
          if (await caches.match(url)) return;
          const res = await fetch(url, { credentials: 'same-origin' });
          if (res.ok) {
            await cache.put(url, res.redirected ? new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers }) : res);
            stored += 1;
          }
        })
      );
      return stored;
    } catch (err) {
      console.warn('ServiceWorkerManager: cacheLoadedStaticAssets failed', err);
      return 0;
    }
  }

  static getState(): ServiceWorkerState {
    return {
      isRegistered: !!this.registration,
      isOfflineReady: this.isOfflineReady,
      isUpdateAvailable: this.isUpdateAvailable,
      registration: this.registration,
    };
  }

  private static notify(): void {
    const state = this.getState();
    for (const listener of this.listeners) {
      try {
        listener(state);
      } catch { /* intentional: SW warm-up is best-effort */ }
    }
  }

  /** True while the user is on a live scoring screen. */
  static isScoringRouteActive(): boolean {
    if (typeof window === 'undefined') return false;
    return window.location.pathname.startsWith('/matches/score/');
  }

  /** Reload seam — isolated so tests can observe reloads without a real navigation. */
  private static reloadPage(): void {
    window.location.reload();
  }

  /**
   * Applies the waiting update safely (PWA programme P4, R1/R2).
   *
   * The mid-scoring confirmation lives in the UI now (SyncProvider's
   * ConfirmationDialog) — this method only performs the activation:
   * it asks the waiting worker to skip waiting and reloads when the
   * new worker actually takes control (controllerchange), so the
   * reload can never land on the old worker and silently lose the
   * update. A timed fallback reloads anyway if activation stalls.
   * With no waiting worker, it reloads immediately (unchanged
   * legacy behaviour for a spurious apply).
   */
  static applyUpdate(): void {
    if (typeof window === 'undefined') return;

    const waiting = this.registration?.waiting;
    if (!waiting) {
      this.reloadPage();
      return;
    }

    let reloaded = false;
    const reloadOnce = () => {
      if (reloaded) return;
      reloaded = true;
      this.reloadPage();
    };

    if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
      navigator.serviceWorker.addEventListener('controllerchange', reloadOnce);
    }
    waiting.postMessage({ type: 'SKIP_WAITING' });
    window.setTimeout(reloadOnce, 1500);
  }
}
