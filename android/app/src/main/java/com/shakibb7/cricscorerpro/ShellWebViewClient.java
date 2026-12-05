package com.shakibb7.cricscorerpro;

import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Phase 1.5 native route interceptor for the Capacitor shell.
 *
 * The static export only contains placeholder shells for the app's
 * dynamic routes (segment "_", e.g. public/matches/score/_/index.html).
 * Before this client, a navigation to a real dynamic URL such as
 * /matches/score/<realId>/ missed in Capacitor's local server, which
 * loaded server.errorPath (404.html); that page's JS redirector then
 * location.replace()d to the placeholder shell - TWO full document
 * loads for every dynamic-route tap.
 *
 * This client intercepts the main-frame document request for a real
 * dynamic URL and serves the placeholder shell's bytes AT the real
 * URL. The page therefore mounts in ONE load, the URL keeps the real
 * id, and useShellRouteParam recovers that id from
 * window.location.pathname (its documented fallback (b),
 * "pattern-fallback serving, where the real path survives").
 *
 * Anything that is not an exact dynamic-route document request -
 * static routes, placeholder URLs themselves, sub-resources, non-GET
 * requests, other schemes/hosts, and every failure inside this
 * class - falls through to BridgeWebViewClient (Capacitor's local
 * server / 404.html errorPath), so the old redirector path remains
 * the fallback if this mapping ever misses.
 *
 * The pattern table below MUST mirror DYNAMIC_ROUTE_PATTERNS in
 * src/lib/shellRoutes.ts exactly (same prefixes, same dynamic
 * segment indices, same placeholder paths). The in-repo unit test
 * src/__tests__/shell-webview-client-drift.test.ts parses both
 * tables and fails CI on any drift (bug hunt 3, P3-5); the probe
 * rig (~/workspace/rigs/shell-probe-intercept.cjs) checks the same
 * parity behaviourally.
 */
public class ShellWebViewClient extends BridgeWebViewClient {

    // Mirror of DYNAMIC_ROUTE_PATTERNS (src/lib/shellRoutes.ts).
    // PATTERN_PREFIXES[i] are the path segments before the dynamic
    // segment, PATTERN_SEGMENT_INDICES[i] is the index of the dynamic
    // segment, and PATTERN_PLACEHOLDER_ASSETS[i] is the exported
    // placeholder document for that pattern inside the APK assets
    // ("public" + placeholderPath + "index.html").
    private static final String[][] PATTERN_PREFIXES = {
            {"matches", "score"},
            {"matches", "center"},
            {"matches", "summary"},
            {"matches", "join"},
            {"players"},
            {"tournaments"},
            {"live", "tournament"},
            {"live"},
    };

    private static final int[] PATTERN_SEGMENT_INDICES = {2, 2, 2, 2, 1, 1, 2, 1};

    private static final String[] PATTERN_PLACEHOLDER_ASSETS = {
            "public/matches/score/_/index.html",
            "public/matches/center/_/index.html",
            "public/matches/summary/_/index.html",
            "public/matches/join/_/index.html",
            "public/players/_/index.html",
            "public/tournaments/_/index.html",
            "public/live/tournament/_/index.html",
            "public/live/_/index.html",
    };

    // RSC/flight payload assets for the placeholder shells, parallel
    // to the table above: "public" + placeholderPath + "index.txt".
    // Client-side (soft) navigations to a dynamic route make Next.js
    // fetch the route's flight payload instead of a document; see
    // shouldInterceptRequest for when this mapping applies.
    private static final String[] PATTERN_PLACEHOLDER_TXT_ASSETS = {
            "public/matches/score/_/index.txt",
            "public/matches/center/_/index.txt",
            "public/matches/summary/_/index.txt",
            "public/matches/join/_/index.txt",
            "public/players/_/index.txt",
            "public/tournaments/_/index.txt",
            "public/live/tournament/_/index.txt",
            "public/live/_/index.txt",
    };

    public ShellWebViewClient(Bridge bridge) {
        super(bridge);
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        try {
            WebResourceResponse response = tryIntercept(view, request);
            if (response != null) {
                return response;
            }
        } catch (Throwable ignored) {
            // Defensive by design: any failure here must degrade to
            // Capacitor's normal serving (local server + errorPath),
            // never break a navigation.
        }
        return super.shouldInterceptRequest(view, request);
    }

    /**
     * Returns a response for a request this interceptor owns, or
     * null to let Capacitor handle the request normally.
     */
    private WebResourceResponse tryIntercept(WebView view, WebResourceRequest request) {
        if (view == null || request == null) {
            return null;
        }
        if (!"GET".equals(request.getMethod())) {
            return null;
        }
        Uri url = request.getUrl();
        if (url == null) {
            return null;
        }
        // Capacitor defaults (capacitor.config.ts: androidScheme
        // 'https', no hostname override) serve the app from
        // https://localhost. Anything else is not ours to rewrite.
        if (!"https".equals(url.getScheme()) || !"localhost".equals(url.getHost())) {
            return null;
        }
        // Match on the RAW (still percent-encoded) path: the pattern
        // prefixes are plain ASCII, and dynamic ids in this app are
        // plain [A-Za-z0-9_-] except name-based player keys, which are
        // "n_" + encodeURIComponent(name) - decoding here could turn
        // an encoded '/' or other separator inside a name into a fake
        // segment boundary. The raw segment is only ever compared
        // against "" and "_", never decoded.
        String rawPath = url.getEncodedPath();
        if (rawPath == null) {
            rawPath = url.getPath();
        }
        if (rawPath == null) {
            return null;
        }

        boolean mainFrame = request.isForMainFrame();

        // RSC/flight payload requests are not main-frame and carry
        // the real dynamic path plus a payload suffix (see below).
        // Strip a trailing payload suffix before pattern matching so
        // both cases share the exact-segment rule.
        //
        // P3-7 tightening: the suffix alone is not enough — a plain
        // fetch() of a real .txt asset under a dynamic prefix would
        // otherwise be served the placeholder flight payload. Flight
        // requests are positively identified by the headers Next.js
        // always sends (RSC / Next-Router-*); without one of them a
        // non-main-frame request is not ours. Sub-frame DOCUMENT
        // loads (no .txt suffix) also fall through to Capacitor
        // here — deliberately: the app has no iframes under these
        // prefixes today, and serving an app document into a frame
        // is not a behaviour to grow by accident. Residual: if a
        // future feature iframes a dynamic route, that frame takes
        // the old 404-redirector path (functional, slower).
        String pathForMatch = rawPath;
        boolean payloadRequest = false;
        if (!mainFrame) {
            if (!isFlightPayloadRequest(request)) {
                return null;
            }
            if (rawPath.endsWith("/index.txt")) {
                pathForMatch = rawPath.substring(0, rawPath.length() - "/index.txt".length());
                payloadRequest = true;
            } else if (rawPath.endsWith(".txt")) {
                pathForMatch = rawPath.substring(0, rawPath.length() - ".txt".length());
                payloadRequest = true;
            } else {
                return null;
            }
        }

        String[] segments = splitRawPath(pathForMatch);
        if (segments == null) {
            return null;
        }

        for (int i = 0; i < PATTERN_PREFIXES.length; i++) {
            int segmentIndex = PATTERN_SEGMENT_INDICES[i];
            // Paths in this app are exactly /prefix/<id>/ - require
            // the dynamic segment to be the LAST non-empty segment.
            // Extra trailing segments mean this is some other path;
            // do not intercept.
            if (segments.length != segmentIndex + 1) {
                continue;
            }
            String[] prefix = PATTERN_PREFIXES[i];
            boolean prefixOk = true;
            for (int s = 0; s < segmentIndex; s++) {
                if (!prefix[s].equals(segments[s])) {
                    prefixOk = false;
                    break;
                }
            }
            if (!prefixOk) {
                continue;
            }
            String dynamicSegment = segments[segmentIndex];
            if (dynamicSegment.length() == 0 || "_".equals(dynamicSegment)) {
                // Placeholder URL itself (or empty): Capacitor's
                // local server serves the real file directly.
                return null;
            }
            String assetPath = payloadRequest
                    ? PATTERN_PLACEHOLDER_TXT_ASSETS[i]
                    : PATTERN_PLACEHOLDER_ASSETS[i];
            try {
                InputStream input = view.getContext().getAssets().open(assetPath);
                String mime = payloadRequest ? "text/plain" : "text/html";
                WebResourceResponse response = new WebResourceResponse(mime, "UTF-8", input);
                // P3-6: give the synthetic response an explicit
                // status line and headers instead of a bare default
                // 200. Cache-Control: no-store is the load-bearing
                // one — this placeholder shell is served AT a real
                // record URL, and no HTTP cache layer in the WebView
                // may store it under that URL (a later visit would
                // otherwise risk a stale shell for a live record).
                // Content-Length is deliberately NOT set: the asset
                // stream's length is not known without reading it
                // fully here. Residual (documented, not fixable from
                // shouldInterceptRequest): once this response is
                // returned, a mid-stream asset read failure cannot
                // fall back to Capacitor's errorPath — the stream is
                // consumed on WebView threads after return. The
                // assets are packaged in the APK and opened
                // successfully above, so that window is minimal.
                response.setStatusCodeAndReasonPhrase(200, "OK");
                Map<String, String> headers = new HashMap<>();
                headers.put("Cache-Control", "no-store");
                headers.put("Content-Type", mime + "; charset=UTF-8");
                response.setResponseHeaders(headers);
                return response;
            } catch (Throwable assetMissing) {
                // Placeholder asset absent (e.g. a payload file the
                // export did not emit): fall through to Capacitor's
                // normal handling instead of failing the request.
                return null;
            }
        }
        return null;
    }

    /**
     * True when a non-main-frame request positively identifies as a
     * Next.js RSC/flight payload request via its headers (P3-7).
     * Header names from Chromium are matched case-insensitively.
     */
    private static boolean isFlightPayloadRequest(WebResourceRequest request) {
        Map<String, String> headers = request.getRequestHeaders();
        if (headers == null) {
            return false;
        }
        for (String name : headers.keySet()) {
            if (name == null) {
                continue;
            }
            String lower = name.toLowerCase(java.util.Locale.ROOT);
            if (lower.equals("rsc")
                    || lower.equals("next-router-state-tree")
                    || lower.equals("next-router-prefetch")
                    || lower.equals("next-url")) {
                return true;
            }
        }
        return false;
    }

    /** Splits a raw URL path into its non-empty segments, undecoded. */
    private static String[] splitRawPath(String rawPath) {
        String[] parts = rawPath.split("/");
        List<String> segments = new ArrayList<>();
        for (String part : parts) {
            if (part != null && part.length() > 0) {
                segments.add(part);
            }
        }
        return segments.toArray(new String[0]);
    }
}
