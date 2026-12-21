import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Safari SW redirect pins (2026-12-21). Cloudflare Pages
 * pretty-URL redirects make fetch() return redirected=true;
 * serving such a cached response for a navigation makes Safari
 * refuse the page ("Response served by service worker has
 * redirections"). sw.js must strip redirects before caching
 * (install precache, navigation revalidate, warm) and before
 * serving any cached navigation/fallback document.
 */
const sw = readFileSync(join(process.cwd(), 'public/sw.js'), 'utf8');

describe('service worker redirect stripping', () => {
  it('defines stripRedirect rebuilding redirected responses', () => {
    expect(sw).toContain('function stripRedirect(response)');
    expect(sw).toContain('if (!response || !response.redirected) return response;');
    expect(sw).toContain('new Response(response.body');
  });

  it('caches only stripped responses on install, navigation and warm', () => {
    expect(sw).toContain('shellCache.put(resource, stripRedirect(response))');
    expect(sw).toContain('const networkResponse = stripRedirect(rawResponse);');
    expect(sw).toContain('runtimeCache.put(url, stripRedirect(res))');
  });

  it('serves only stripped cached navigation documents', () => {
    expect(sw).toContain('return stripRedirect(runtimeResponse);');
    expect(sw).toContain('return stripRedirect(cachedResponse);');
    expect(sw).toContain('return stripRedirect(rootResponse);');
    expect(sw).toContain('return stripRedirect(offlineResponse);');
  });
});
