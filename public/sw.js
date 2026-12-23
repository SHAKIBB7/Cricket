/**
 * Cricket Scorer Pro — Enterprise Service Worker
 * Version: 2.3.100 (keep in step with CACHE_VERSION below)
 *
 * Provides offline-first application shell caching, resilient runtime caching,
 * atomic cache migrations, safe update lifecycle, and background sync triggers.
 */

const CACHE_VERSION = 'v2.3.100';
const SHELL_CACHE = `cric-scorer-shell-${CACHE_VERSION}`;
const RUNTIME_CACHE = `cric-scorer-runtime-${CACHE_VERSION}`;
const STATIC_ASSET_CACHE = `cric-scorer-static-${CACHE_VERSION}`;

// Cache size bounds (bug hunt P-3): the runtime cache in
// particular accumulates effectively unbounded distinct keys
// (every RSC payload URL is a new entry), which on a
// storage-tight device eventually hits the storage quota.
// Oldest entries (Cache API keys() is insertion-ordered) are
// evicted once a cache grows past its limit. The shell cache
// is bounded by the precache list and needs no limit.
const RUNTIME_CACHE_LIMIT = 400; // Offline Phase 1: all-route warm set
const STATIC_CACHE_LIMIT = 400;

function cacheLimitFor(cacheName) {
  return cacheName === STATIC_ASSET_CACHE ? STATIC_CACHE_LIMIT : RUNTIME_CACHE_LIMIT;
}

/**
 * Best-effort cache write (bug hunt P-3): a QuotaExceededError
 * from cache.put must NEVER turn a successful network response
 * into a failure — caching is an optimisation, the response is
 * the product. Never rejects.
 */

/**
 * Safari navigation guard (2026-12-21): Cloudflare Pages pretty-URL
 * redirects (e.g. /offline -> /offline/) make fetch() return a
 * response with redirected=true. Caching and later serving that
 * response for a navigation makes Safari refuse the page outright:
 * "Response served by service worker has redirections". Strip the
 * redirect flag by rebuilding the response before it is cached or
 * served for a navigation. Non-redirected responses pass through.
 */
function stripRedirect(response) {
  if (!response || !response.redirected) return response;
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

async function safeCachePut(cache, request, response) {
  try {
    await cache.put(request, response);
  } catch {
    // Quota or serialization failure: drop the cache write.
  }
}

/**
 * Evicts oldest entries while a cache exceeds its limit.
 * Housekeeping only — callers invoke it WITHOUT awaiting so it
 * never delays a response. Never rejects.
 */
// F: essential warmed documents are exempt from trim eviction.
// OfflineSetupService warms these route documents first, so
// they are the OLDEST runtime entries — plain FIFO trim evicted
// exactly the offline routes the warm existed to protect.
const ESSENTIAL_WARMED_PATHS = new Set([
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
]);

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    let excess = keys.length - maxEntries;
    for (const key of keys) {
      if (excess <= 0) break;
      let pathname = '';
      try {
        pathname = new URL(key.url).pathname;
      } catch {
        pathname = '';
      }
      if (ESSENTIAL_WARMED_PATHS.has(pathname)) continue;
      await cache.delete(key);
      excess -= 1;
    }
  } catch {
    // Ignore: trimming must never break request handling.
  }
}

// Essential App Shell resources cached at install time.
//
// Precache diet (2026-11-20, live-measure ranked list #2): this
// list used to carry 38 entries / ~1.63 MB — full HTML documents
// for 10 routes and both Bengali font TTFs (~271 KB) included —
// and every byte of it is re-downloaded on EVERY release (every
// CACHE_VERSION bump). Route documents and fonts are now cached
// at runtime instead, through paths that already exist:
//   - Navigations are stale-while-revalidate with the runtime
//     cache consulted first (handleNavigationRequest), and
//     OfflineSetupService warms every route document + its
//     referenced chunks into the caches on first online visit,
//     so offline navigation to those routes keeps working.
//   - /fonts/* is cache-first via the static-asset branch of
//     the fetch handler below (fonts are immutable files).
// What stays precached is only the true shell: the root and
// offline documents (the navigation fallbacks), the manifest,
// the icons, and the illustration set below.
const PRECACHE_RESOURCES = [
  '/',
  '/offline',
  '/manifest.json',
  '/apple-touch-icon.png',
  '/apple-touch-icon-precomposed.png',
  '/assets/icon/cricket.png',
  '/assets/icon/cricket_background.png',
  '/assets/icon/cricket_foreground.png',
  // Image-immediacy polish (2026-11-11): the illustration set +
  // stadium poster precache WITH the shell, so page media is
  // device-resident before any page mounts it (the owner saw
  // images arrive noticeably after the text). ~216 KB total.
  '/assets/illustrations/stadium_poster.png',
  '/assets/illustrations/batting_intent.png',
  '/assets/illustrations/boundary_percentage.png',
  '/assets/illustrations/chase_batsman.png',
  '/assets/illustrations/man_of_match.png',
  '/assets/illustrations/non_strike_batsman.png',
  '/assets/illustrations/opening_bowler.png',
  '/assets/illustrations/running.png',
  '/assets/illustrations/st_bat.png',
  '/assets/illustrations/strike_batsman.png'
  // NOTE: /assets/animations/*.json entries were removed — those public files
  // were deleted as unused duplicates (the app imports the root animations/
  // copies through the bundler), so precaching them only wasted 4 fetches.
];

// Sensitive or external endpoints that must NEVER be cached by the Service Worker
const CACHE_EXCLUSION_PATTERNS = [
  /supabase\.co/i,
  /firebaseapp\.com/i,
  /googleapis\.com/i,
  /maps\.gstatic\.com/i,
  /identitytoolkit/i,
  /firestore\.googleapis/i,
  /\/auth\//i,
  /\/api\/auth/i,
  /token/i,
  /oauth/i,
  /chrome-extension/i
];

/**
 * Helper to determine whether a request should be excluded from caching
 */
function isExcluded(url) {
  return CACHE_EXCLUSION_PATTERNS.some((pattern) => pattern.test(url));
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. INSTALL LIFECYCLE
// ─────────────────────────────────────────────────────────────────────────────
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shellCache = await caches.open(SHELL_CACHE);
      // Atomic precache with failure tolerance per resource to avoid failing install
      // if optional media is missing
      await Promise.allSettled(
        PRECACHE_RESOURCES.map(async (resource) => {
          try {
            const response = await fetch(resource, { credentials: 'same-origin' });
            if (response.ok) {
              await shellCache.put(resource, stripRedirect(response));
            }
          } catch {
            // Non-blocking for secondary assets
          }
        })
      );
    })()
  );
  // Do NOT automatically call skipWaiting() here so active cricket matches
  // are never abruptly interrupted. Client triggers SKIP_WAITING when safe.
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. ACTIVATE LIFECYCLE
// ─────────────────────────────────────────────────────────────────────────────
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Atomic cleanup of obsolete caches
      const activeCacheKeys = [SHELL_CACHE, RUNTIME_CACHE, STATIC_ASSET_CACHE];
      const allCacheNames = await caches.keys();

      await Promise.all(
        allCacheNames.map(async (cacheName) => {
          if (!activeCacheKeys.includes(cacheName)) {
            await caches.delete(cacheName);
          }
        })
      );

      // Claim clients immediately on successful activation
      await self.clients.claim();

      // Notify clients that offline cache is ready and active
      const clients = await self.clients.matchAll();
      for (const client of clients) {
        client.postMessage({ type: 'CRIC_SW_ACTIVATED', version: CACHE_VERSION });
      }
    })()
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. FETCH INTERCEPTION & STRATEGIES
// ─────────────────────────────────────────────────────────────────────────────
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = request.url;

  // 1. Only handle GET requests
  if (request.method !== 'GET') {
    return;
  }


  // 2. Enforce strict security exclusion for auth, tokens, and Supabase calls
  if (isExcluded(url)) {
    return;
  }

  // 3. Navigation Requests (HTML Pages / App Shell)
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigationRequest(request, event));
    return;
  }

  // 4. Static Next.js Bundles (_next/static/*) and the Bengali
  // font TTFs (/fonts/*) -> Cache-First. Both are immutable,
  // content-stable files. The fonts joined this branch with the
  // 2026-11-20 precache diet: they used to be precached, now
  // they are cached here on first use instead.
  if (url.includes('/_next/static/') || url.includes('/fonts/')) {
    event.respondWith(handleCacheFirst(request, STATIC_ASSET_CACHE));
    return;
  }

  // 5. Local Assets, Icons, Animations, Illustrations -> Stale-While-Revalidate
  if (
    url.includes('/assets/') ||
    url.includes('/manifest.json')
  ) {
    event.respondWith(handleStaleWhileRevalidate(request, RUNTIME_CACHE));
    return;
  }

  // 6. Generic same-origin requests -> Network-First with fallback
  if (url.startsWith(self.location.origin)) {
    event.respondWith(handleNetworkFirst(request, RUNTIME_CACHE));
  }
});

/**
 * Strategy: Navigation Requests — Stale-While-Revalidate
 * (performance round, 2026-11-11). The cached document renders
 * INSTANTLY: app launches and cold navigations never wait on
 * the network (the previous network-first strategy made every
 * cold start pay a full document fetch on mobile data — the
 * owner's 'laggy' report). A background fetch refreshes the
 * cache for next time; app freshness itself is still governed
 * by the SW update flow (new CACHE_VERSION -> Update Ready).
 */
async function handleNavigationRequest(request, event) {
  const networkPromise = fetch(request)
    .then(async (rawResponse) => {
      const networkResponse = stripRedirect(rawResponse);
      if (networkResponse.ok) {
        // Bug hunt P-3: the cache writes are guarded as one
        // best-effort block — if storage quota rejects a put,
        // the good network document must still be returned,
        // not funnelled into the .catch below as if the fetch
        // itself had failed.
        try {
          const cache = await caches.open(RUNTIME_CACHE);
          await cache.put(request, networkResponse.clone());
          trimCache(RUNTIME_CACHE, RUNTIME_CACHE_LIMIT);
        } catch {
          // Best-effort: the runtime copy simply isn't saved.
        }
        // Version-skew fix (2026-11-12): also refresh the
        // precached shell copy of this route. The shell copy is
        // written once at install; without this, caches.match
        // could keep serving the install-time document for a
        // precached route long after deploys moved on, trapping
        // the client in a stale build (dead navigation).
        try {
          if (PRECACHE_RESOURCES.includes(new URL(request.url).pathname)) {
            const shellCache = await caches.open(SHELL_CACHE);
            await shellCache.put(request, networkResponse.clone());
          }
        } catch {
          // Best-effort convergence; the runtime copy is saved.
        }
      }
      return networkResponse;
    })
    .catch(() => null);
  if (event) {
    event.waitUntil(networkPromise);
  }

  // Serve the freshest document we have: the runtime cache
  // holds the last successful navigation fetch (revalidated),
  // while the shell precache can still hold an install-time
  // copy. Runtime first, then any cache (shell/offline).
  const runtimeCache = await caches.open(RUNTIME_CACHE);
  const runtimeResponse = await runtimeCache.match(request);
  if (runtimeResponse) {
    return stripRedirect(runtimeResponse);
  }

  // Serve the cached document immediately when we have one.
  const cachedResponse = await caches.match(request);
  if (cachedResponse) {
    return stripRedirect(cachedResponse);
  }

  // First visit (nothing cached): wait for the network copy.
  const networkResponse = await networkPromise;
  if (networkResponse) {
    return networkResponse;
  }

  // Fallback 1: Try Root App Shell (for client-side routing)
  const rootResponse = await caches.match('/');
  if (rootResponse) {
    return stripRedirect(rootResponse);
  }

  // Fallback 3: Dedicated Offline Fallback Page
  const offlineResponse = await caches.match('/offline');
  if (offlineResponse) {
    return stripRedirect(offlineResponse);
  }

  return new Response('Offline — Please check your network connection.', {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

/**
 * Strategy: Cache-First (for immutable Next.js static files)
 */
async function handleCacheFirst(request, cacheName) {
  const cachedResponse = await caches.match(request);
  if (cachedResponse) {
    return cachedResponse;
  }

  try {
    const networkResponse = await fetch(request);
    if (networkResponse.ok) {
      const cache = await caches.open(cacheName);
      // F: await the put so trim sees (and bounds) the new entry.
      await safeCachePut(cache, request, networkResponse.clone());
      trimCache(cacheName, cacheLimitFor(cacheName));
    }
    return networkResponse;
  } catch (err) {
    return new Response('', { status: 408, statusText: 'Request Timeout' });
  }
}

/**
 * Strategy: Stale-While-Revalidate (for assets and media)
 */
async function handleStaleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cachedResponse = await cache.match(request);

  const fetchPromise = fetch(request)
    .then(async (networkResponse) => {
      if (networkResponse.ok) {
        await safeCachePut(cache, request, networkResponse.clone());
        trimCache(cacheName, cacheLimitFor(cacheName));
      }
      return networkResponse;
    })
    .catch(() => null);

  return cachedResponse || (await fetchPromise);
}

/**
 * Strategy: Network-First with Cache fallback
 */
async function handleNetworkFirst(request, cacheName) {
  try {
    const networkResponse = await fetch(request);
    if (networkResponse.ok) {
      // Bug hunt P-3: fire-and-forget through the guarded put —
      // a quota rejection here must never reach the catch below
      // and mask a successful fetch as a 503 "offline".
      const cache = await caches.open(cacheName);
      // F: await the put so trim sees (and bounds) the new entry.
      await safeCachePut(cache, request, networkResponse.clone());
      trimCache(cacheName, cacheLimitFor(cacheName));
    }
    return networkResponse;
  } catch {
    const cachedResponse = await caches.match(request);
    if (cachedResponse) {
      return cachedResponse;
    }
    return new Response(JSON.stringify({ error: 'Network unavailable', offline: true }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. CLIENT MESSAGES & SAFE UPDATE CONTROL
// ─────────────────────────────────────────────────────────────────────────────
self.addEventListener('message', (event) => {
  if (!event.data) return;

  if (event.data.type === 'SKIP_WAITING') {
    // Only skip waiting when explicitly requested by client (e.g. idle or user clicked update)
    self.skipWaiting();
  } else if (event.data.type === 'GET_VERSION') {
    event.ports?.[0]?.postMessage({ version: CACHE_VERSION });
  } else if (event.data.type === 'PING') {
    event.ports?.[0]?.postMessage({ pong: true, time: Date.now() });
  } else if (event.data.type === 'VERIFY_CACHE') {
    (async () => {
      try {
        const shellCache = await caches.open(SHELL_CACHE);
        const results = await Promise.all(
          PRECACHE_RESOURCES.map(async (url) => {
            const match = await shellCache.match(url);
            return { url, cached: !!match };
          })
        );
        const missing = results.filter((r) => !r.cached).map((r) => r.url);
        event.ports?.[0]?.postMessage({
          verified: missing.length === 0,
          cachedCount: results.length - missing.length,
          total: results.length,
          missing,
        });
      } catch (err) {
        event.ports?.[0]?.postMessage({ verified: false, error: String(err) });
      }
    })();
  } else if (event.data.type === 'WARM_RESOURCES') {
    (async () => {
      const urls = event.data.urls || [];
      const runtimeCache = await caches.open(RUNTIME_CACHE);
      await Promise.allSettled(
        urls.map(async (url) => {
          try {
            const res = await fetch(url, { credentials: 'same-origin' });
            if (res.ok) await runtimeCache.put(url, stripRedirect(res));
          } catch {}
        })
      );
      trimCache(RUNTIME_CACHE, RUNTIME_CACHE_LIMIT);
      event.ports?.[0]?.postMessage({ warmed: true });
    })();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. BACKGROUND SYNC (Where supported by browser)
// ─────────────────────────────────────────────────────────────────────────────
self.addEventListener('sync', (event) => {
  if (event.tag === 'cric-sync-queue') {
    event.waitUntil(
      (async () => {
        const clients = await self.clients.matchAll();
        for (const client of clients) {
          client.postMessage({ type: 'TRIGGER_BACKGROUND_SYNC' });
        }
      })()
    );
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. WEB PUSH — LIVE MATCH NOTIFICATIONS (Phase 5, 2026-12-01)
// ─────────────────────────────────────────────────────────────────────────────
// Payloads are JSON { title, body, url, tag } built by
// LivePushService and delivered by /api/push/send. The url is an
// absolute /live/{matchId} URL constructed server-side from the
// request origin. pushTargetUrl() reduces it to a same-origin
// /live/ path — anything else (foreign origin, another app path,
// a backslash anywhere: WHATWG URL parsing treats '\' as '/' for
// special schemes, so '/\evil.com' would otherwise resolve
// off-origin — Bug Hunt 4 A-F5) is dropped to '/' rather than
// trusted. A malformed payload still shows a generic notification
// (userVisibleOnly subscriptions must show SOMETHING per push).
function pushTargetUrl(raw) {
  if (typeof raw !== 'string' || raw.includes('\\')) return '/';
  let path = raw;
  if (!path.startsWith('/')) {
    try {
      const parsed = new URL(raw);
      if (parsed.origin !== self.location.origin) return '/';
      path = parsed.pathname + parsed.search;
    } catch {
      return '/';
    }
  }
  if (path.includes('\\')) return '/';
  return path.startsWith('/live/') ? path : '/';
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    try {
      data = { body: event.data ? event.data.text() : '' };
    } catch {
      data = {};
    }
  }
  const title =
    typeof data.title === 'string' && data.title ? data.title : 'Cricket Scorer Pro';
  const url = pushTargetUrl(data.url);
  const tag = typeof data.tag === 'string' && data.tag ? data.tag : undefined;
  const options = {
    body: typeof data.body === 'string' ? data.body : '',
    icon: '/assets/icon/cricket.png',
    badge: '/apple-touch-icon.png',
    tag,
    // Bug Hunt 4 A-F9: every wicket of a match shares one tag, so
    // each new wicket REPLACES the previous notification — without
    // renotify the replacement lands silently on platforms that
    // require it (no sound/vibration for wickets 2..10). renotify
    // is only valid alongside a tag, hence the conditional.
    renotify: tag !== undefined,
    data: { url },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target =
    event.notification.data && typeof event.notification.data.url === 'string'
      ? event.notification.data.url
      : '/';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // A tab already showing this exact page just needs focus.
      for (const client of windows) {
        try {
          if (new URL(client.url).pathname === target) {
            await client.focus();
            return;
          }
        } catch {}
      }
      // Otherwise steer an existing app tab to the match…
      for (const client of windows) {
        if ('navigate' in client) {
          try {
            await client.navigate(target);
            await client.focus();
            return;
          } catch {}
        }
      }
      // …or open a fresh window.
      if (self.clients.openWindow) await self.clients.openWindow(target);
    })()
  );
});
