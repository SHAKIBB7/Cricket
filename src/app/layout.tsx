import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Navigation } from '@/components/layout/Navigation';
import { ScoringViewProvider } from '@/context/ScoringViewContext';
import { SyncProvider } from '@/context/SyncContext';
import { PlatformProvider } from '@/context/PlatformContext';
import { LanguageProvider } from '@/context/LanguageContext';
import { AuthProvider } from '@/context/AuthContext';
import { PdfGenerationProvider } from '@/context/PdfGenerationContext';
import { OverlayProvider } from '@/components/overlay/OverlayProvider';
import { AppToastHost } from '@/components/common/AppToast';
import { ErrorReporterMount } from '@/components/ErrorReporterMount';
import { ChunkRecoveryMount } from '@/components/ChunkRecoveryMount';
import { MotionProvider } from '@/components/motion/MotionProvider';

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL || 'https://cricket-theta-snowy.vercel.app'),
  title: {
    default: 'Cric Scorer Pro — Professional Live Cricket Scoring & Tournaments',
    template: '%s | Cric Scorer Pro',
  },
  description:
    'Advanced cross-platform cricket scoring platform for mobile, tablet, and desktop with real-time analytics, event-sourced undo, tournament management, and offline support.',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    title: 'Cric Scorer Pro',
    statusBarStyle: 'black-translucent',
    startupImage: [
      { url: '/splash/splash-1290x2796.jpg', media: '(device-width: 430px) and (device-height: 932px) and (-webkit-device-pixel-ratio: 3)' },
      { url: '/splash/splash-1179x2556.jpg', media: '(device-width: 393px) and (device-height: 852px) and (-webkit-device-pixel-ratio: 3)' },
      { url: '/splash/splash-1170x2532.jpg', media: '(device-width: 390px) and (device-height: 844px) and (-webkit-device-pixel-ratio: 3)' },
      { url: '/splash/splash-1284x2778.jpg', media: '(device-width: 428px) and (device-height: 926px) and (-webkit-device-pixel-ratio: 3)' },
      { url: '/splash/splash-1125x2436.jpg', media: '(device-width: 375px) and (device-height: 812px) and (-webkit-device-pixel-ratio: 3)' },
      { url: '/splash/splash-1242x2688.jpg', media: '(device-width: 414px) and (device-height: 896px) and (-webkit-device-pixel-ratio: 3)' },
      { url: '/splash/splash-828x1792.jpg', media: '(device-width: 414px) and (device-height: 896px) and (-webkit-device-pixel-ratio: 2)' },
      { url: '/splash/splash-750x1334.jpg', media: '(device-width: 375px) and (device-height: 667px) and (-webkit-device-pixel-ratio: 2)' },
      { url: '/splash/splash-1668x2388.jpg', media: '(device-width: 834px) and (device-height: 1194px) and (-webkit-device-pixel-ratio: 2)' },
      { url: '/splash/splash-2048x2732.jpg', media: '(device-width: 1024px) and (device-height: 1366px) and (-webkit-device-pixel-ratio: 2)' },
    ],
  },
  icons: {
    icon: [
      { url: '/assets/icon/cricket.png', sizes: 'any' },
    ],
    apple: [
      { url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
    ],
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: '/',
    siteName: 'Cricket Scorer Pro',
    title: 'Cric Scorer Pro — Professional Live Cricket Scoring & Tournaments',
    description:
      'Advanced cross-platform cricket scoring platform for mobile, tablet, and desktop with real-time analytics, event-sourced undo, tournament management, and offline support.',
    images: [
      {
        url: '/assets/icon/cricket.png',
        width: 512,
        height: 512,
        alt: 'Cricket Scorer Pro',
      },
    ],
  },
  twitter: {
    card: 'summary',
    title: 'Cric Scorer Pro — Professional Live Cricket Scoring & Tournaments',
    description:
      'Advanced cross-platform cricket scoring platform with real-time analytics, event-sourced undo, and offline support.',
    images: ['/assets/icon/cricket.png'],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  // Supporting browsers resize the layout viewport when the on-screen
  // keyboard opens, so bottom-anchored UI is never covered by it.
  // (UnifiedSheet additionally tracks the visual viewport for iOS,
  // where this hint is ignored.)
  interactiveWidget: 'resizes-content',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#070d0b' },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/*
          Content-Security-Policy as a <meta> tag (Capacitor Phase 2):
          the static export has no server to send the header CSP from
          next.config.mjs headers(), so the shell carries the SAME
          policy inline. Directives a meta tag cannot express are
          omitted (frame-ancestors only — the header keeps it on the
          web build; a local native shell has no framing parent to
          defend against). On the web build this meta is additive to
          the identical header policy, so enforcement is unchanged.
          Keep this value in sync with the CSP in next.config.mjs.
        */}
        <meta
          httpEquiv="Content-Security-Policy"
          content={[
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
          ].join('; ')}
        />
        {/* Font preloads to eliminate discovery waterfall.
            Performance fix programme 2026-11-15 (Fix 3): the
            512x512 app icon is NO LONGER preloaded here — it was
            281 KB (optimised to <120 KB in the same change) and,
            as a high-priority preload, competed with the JS/CSS
            needed for first paint on every cold load, while the
            icon itself is only rendered at 24–36 px in the nav.
            The manifest/metadata icon references are unchanged. */}
        <link
          rel="preload"
          href="/fonts/NotoSansBengali-Bold.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <link
          rel="preload"
          href="/fonts/NotoSansBengali-Regular.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        {/* Anti-FOUC & Zero-Restyle Theme Script */}
        <script
          dangerouslySetInnerHTML={{
            // E: BN lang pre-paint — a Bengali user's first paint
            // must already carry lang="bn" (screen readers, font
            // shaping), not flip after LanguageContext mounts.
            __html: `(function(){try{var t=localStorage.getItem('theme');if(t===null||t==='dark'){document.documentElement.classList.add('dark');}if(localStorage.getItem('preferred_language')==='bn'){document.documentElement.lang='bn';}}catch(e){document.documentElement.classList.add('dark');}})();`,
          }}
        />
        {/* Inlined Critical CSS for instant LCP rendering */}
        <style
          id="critical-lcp-css"
          dangerouslySetInnerHTML={{
            __html: `
              @font-face {
                font-family: 'Noto Sans Bengali';
                src: url('/fonts/NotoSansBengali-Regular.woff2') format('woff2');
                font-weight: 400;
                font-style: normal;
                font-display: swap;
              }
              @font-face {
                font-family: 'Noto Sans Bengali';
                src: url('/fonts/NotoSansBengali-Bold.woff2') format('woff2');
                font-weight: 700;
                font-style: normal;
                font-display: swap;
              }
              :root {
                --background: #f5faf7;
                --foreground: #0d1a14;
                --card: #fcfffd;
                --border: #9ebcab;
                --input-border: #74937f;
                --muted: #f1f7f3;
                --primary: #1b7a4e;
              }
              .dark {
                --background: #070d0b;
                --foreground: #f5faf7;
                --card: #0e1813;
                --border: #3d5c4a;
                --input-border: #527a66;
                --muted: #18261f;
                --primary: #10b981;
              }
              html, body { overflow-x: hidden; overflow-x: clip; }
              body {
                background-color: var(--background);
                color: var(--foreground);
                font-family: 'Inter', 'Noto Sans Bengali', system-ui, -apple-system, sans-serif;
                margin: 0;
                padding: 0;
                text-rendering: optimizeLegibility;
                -webkit-font-smoothing: antialiased;
              }
              /* Critical LCP element typography & colors */
              .text-white\/85 { color: rgba(255, 255, 255, 0.85); }
              .text-white\/60 { color: rgba(255, 255, 255, 0.6); }
              .text-white { color: #ffffff; }
              .text-emerald-300 { color: #6ee7b7; }
              .uppercase { text-transform: uppercase; }
              .tracking-wider { letter-spacing: 0.05em; }
              .tracking-tight { letter-spacing: -0.025em; }
              .font-extrabold { font-weight: 800; }
              .font-bold { font-weight: 700; }
              .font-black { font-weight: 900; }
              .font-semibold { font-weight: 600; }
              .text-\[11px\] { font-size: 11px; line-height: 1rem; }
              .text-xs { font-size: clamp(0.625rem, 0.58rem + 0.15vw, 0.6875rem); line-height: 1rem; }
              .truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
              .num-font { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; }
              @keyframes shimmer {
                0% { transform: translateX(-100%); }
                100% { transform: translateX(100%); }
              }
              .animate-shimmer {
                position: relative;
                overflow: hidden;
              }
              .animate-shimmer::after {
                position: absolute;
                inset: 0;
                transform: translateX(-100%);
                background-image: linear-gradient(90deg, rgba(255, 255, 255, 0) 0, rgba(255, 255, 255, 0.06) 50%, rgba(255, 255, 255, 0) 100%);
                animation: shimmer 1.6s infinite ease-in-out;
                content: "";
              }
            `,
          }}
        />
      </head>
      <body className="antialiased">
        <LanguageProvider>
          <AuthProvider>
            <SyncProvider>
              <PlatformProvider>
              <ScoringViewProvider>
                <PdfGenerationProvider>
                  <OverlayProvider>
                    <MotionProvider>
                      <Navigation>{children}</Navigation>
                      <AppToastHost />
                    </MotionProvider>
                  </OverlayProvider>
                <ErrorReporterMount />
                <ChunkRecoveryMount />
                </PdfGenerationProvider>
              </ScoringViewProvider>
              </PlatformProvider>
            </SyncProvider>
          </AuthProvider>
        </LanguageProvider>
      </body>
    </html>
  );
}
