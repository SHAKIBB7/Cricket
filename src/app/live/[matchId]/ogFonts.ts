/**
 * Bengali-capable fonts for the live share card (International
 * programme Phase 0.3, 2026-12-04).
 *
 * Satori (next/og) ships with a Latin-only built-in font, so before
 * this module existed every Bengali team name on the OG/Twitter
 * card drew as boxes. The card now loads static Noto Sans Bengali
 * TTFs (400 + 700, bundled next to this file under ./fonts — full
 * fonts, not unicode-range subsets, so Latin names, digits and
 * scores render from the same face) and hands them to ImageResponse.
 *
 * The bytes are fetched once and cached at module level. Any load
 * failure degrades to an empty font list — the card still renders
 * (Latin fine, Bengali boxed) rather than erroring, matching the
 * route's "never an error" contract.
 */

export const OG_FONT_FAMILY = "'Noto Sans Bengali', sans-serif";

export interface OgFont {
  name: string;
  data: ArrayBuffer;
  weight: 400 | 700;
  style: 'normal';
}

export function buildOgFonts(regular: ArrayBuffer, bold: ArrayBuffer): OgFont[] {
  return [
    { name: 'Noto Sans Bengali', data: regular, weight: 400, style: 'normal' },
    { name: 'Noto Sans Bengali', data: bold, weight: 700, style: 'normal' },
  ];
}

async function readFontAsset(filename: string): Promise<ArrayBuffer> {
  const url = new URL(`./fonts/${filename}`, import.meta.url);
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    // Edge runtime: the platform serves the emitted asset over HTTP.
    const res = await fetch(url);
    return res.arrayBuffer();
  }
  // Node runtime: fetch() cannot read file:// URLs — read from disk.
  // (The first implementation used fetch() unconditionally and silently
  // degraded to zero fonts under the Node runtime, which then failed the
  // build prerender: Satori requires at least one font when the fonts
  // option is passed. Caught by the v2.2.30 central build gate.)
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const buf = await readFile(fileURLToPath(url));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

let cached: Promise<OgFont[]> | null = null;

export function loadOgFonts(): Promise<OgFont[]> {
  if (!cached) {
    cached = (async () => {
      try {
        const [regular, bold] = await Promise.all([
          readFontAsset('NotoSansBengali-Regular.ttf'),
          readFontAsset('NotoSansBengali-Bold.ttf'),
        ]);
        return buildOgFonts(regular, bold);
      } catch {
        return [];
      }
    })();
  }
  return cached;
}
