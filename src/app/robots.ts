import { MetadataRoute } from 'next';

// Next 15 requires metadata routes to opt into static rendering
// explicitly when the Capacitor shell build uses output: 'export'
// (Next 14 treated them as implicitly static). The web build already
// prerendered this route as static, so behaviour is unchanged.
export const dynamic = 'force-static';

export default function robots(): MetadataRoute.Robots {
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://cricket-theta-snowy.vercel.app';

  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/tournaments', '/teams', '/analytics'],
        disallow: [
          '/matches/score/',
          '/matches/new',
          '/matches/opening-players',
          '/profile',
          '/offline',
        ],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}
