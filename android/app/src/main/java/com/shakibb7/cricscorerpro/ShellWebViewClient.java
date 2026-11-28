package com.shakibb7.cricscorerpro;

import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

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
 * segment indices, same placeholder paths). The probe rig
 * (~/workspace/rigs/shell-probe-intercept.cjs) extracts this table
 * and compares it against shellRoutes.ts as a drift guard.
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
            {"players"},
            {"tournaments"},
            {"live"},
    };

    private static final int[] PATTERN_SEGMENT_INDICES = {2, 2, 2, 1, 1, 1};

    private static final String[] PATTERN_PLACEHOLDER_ASSETS = {
            "public/matches/score/_/index.html",
            "public/matches/center/_/index.html",
            "public/matches/summary/_/index.html",
            "public/players/_/index.html",
            "public/tournaments/_/index.html",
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
            "public/players/_/index.txt",
            "public/tournaments/_/index.txt",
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
        String pathForMatch = rawPath;
        boolean payloadRequest = false;
        if (!mainFrame) {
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
                return new WebResourceResponse(mime, "UTF-8", input);
            } catch (Throwable assetMissing) {
                // Placeholder asset absent (e.g. a payload file the
                // export did not emit): fall through to Capacitor's
                // normal handling instead of failing the request.
                return null;
            }
        }
        return null;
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
