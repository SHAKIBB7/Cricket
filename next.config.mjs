/** @type {import('next').NextConfig} */

// Capacitor shell build (Phase 1): CAPACITOR_BUILD=1 switches the
// config to a static export for the native wrapper. The production
// Vercel build never sets it, so the web behaviour below is
// byte-for-byte what it has always been; headers() is omitted only
// in the shell build, where Next ignores it anyway (the CSP travels
// as a <meta> tag in the root layout instead — see layout.tsx).
const isShellBuild = process.env.CAPACITOR_BUILD === '1';

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  compress: true,
  // Image optimization is ON (the old images config disabled it entirely).
  // No component uses next/image yet, so this changes nothing at runtime
  // today; the actual byte savings came from optimizing the files in
  // public/assets in place (8.4 MB -> 0.73 MB, same paths). The flag removal
  // means any future next/image adoption gets the optimizer automatically.
  // Next 15: outputFileTracingIncludes is a stable top-level key
  // (it lived under experimental in Next 14). The OG/Twitter
  // share-card routes read the bundled Noto Sans Bengali TTFs from
  // disk at runtime (Phase 0.3); without an explicit include, file
  // tracing omits them from the serverless bundle and the card
  // silently degrades to the Latin-only fallback font.
  outputFileTracingIncludes: {
    // NOTE the '*' segment: in a glob, '[matchId]' would be a
    // character class, not the literal route directory name.
    '/live/[matchId]/opengraph-image': ['./src/app/live/*/fonts/*.ttf'],
    '/live/[matchId]/twitter-image': ['./src/app/live/*/fonts/*.ttf'],
  },
  experimental: {
    // Next 15 loads src/instrumentation.ts (the Sentry server boot
    // hook, Phase 0.4) by default — the Next 14.2-era
    // experimental.instrumentationHook flag is gone.
    optimizePackageImports: [
      'lucide-react',
      'framer-motion',
      'clsx',
      'tailwind-merge',
    ],
  },
  ...(isShellBuild
    ? {
        output: 'export',
        trailingSlash: true,
      }
    : {
        async headers() {
          return [
            {
              source: '/sw.js',
              headers: [
                { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
                { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
                { key: 'Service-Worker-Allowed', value: '/' }
              ]
            },
            {
              source: '/_next/static/(.*)',
              headers: [
                { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }
              ]
            },
            {
              source: '/fonts/(.*)',
              headers: [
                { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }
              ]
            },
            {
              source: '/assets/(.*)',
              headers: [
                { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }
              ]
            },
            {
              source: '/(.*)',
              headers: [
                // Content-Security-Policy (bug hunt P-5): a second
                // line of defence behind React's escaping, for an app
                // rendering large amounts of user-generated text.
                // Scoped to the origins the app actually uses:
                // Google APIs/GIS + gstatic (auth, Drive, Maps),
                // Firebase (auth + Firestore websockets), Supabase,
                // and Google Fonts. 'unsafe-inline' for script/style
                // covers Next's inline bootstrap and the layout's
                // static theme-init script / critical CSS blocks.
                // NOTE: a copy of this policy (minus frame-ancestors,
                // which meta cannot express) ships as a <meta> tag in
                // src/app/layout.tsx for the Capacitor shell — keep
                // the two in sync.
                {
                  key: 'Content-Security-Policy',
                  value: [
                    "default-src 'self'",
                    "script-src 'self' 'unsafe-inline' https://apis.google.com https://www.gstatic.com https://accounts.google.com https://maps.googleapis.com https://maps.gstatic.com",
                    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
                    "img-src 'self' data: blob: https:",
                    "font-src 'self' data: https://fonts.gstatic.com",
                    "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://*.supabase.co wss://*.supabase.co https://maps.googleapis.com https://accounts.google.com https://overpass-api.de https://overpass.kumi.systems https://nominatim.openstreetmap.org https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.ingest.de.sentry.io https://cricprobd-push.taimurshakib7.workers.dev",
                    "frame-src https://accounts.google.com https://*.firebaseapp.com",
                    "worker-src 'self' blob:",
                    "object-src 'none'",
                    "base-uri 'self'",
                    "form-action 'self'",
                    "frame-ancestors 'none'",
                  ].join('; '),
                },
                { key: 'X-Frame-Options', value: 'DENY' },
                { key: 'X-Content-Type-Options', value: 'nosniff' },
                { key: 'X-XSS-Protection', value: '1; mode=block' },
                { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
                { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
                { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
                // COOP (2026-12-20 hardening): isolate the opener
                // chain; allow-popups keeps the Google sign-in
                // popup working. Mirrored in public/_headers.
                { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' }
              ],
            },
          ];
        },
      }),
};

export default nextConfig;
