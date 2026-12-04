/**
 * International programme Phase 0.3 (2026-12-04) — OG card fonts.
 *
 * Pins for ogFonts: the share card's ImageResponse must be handed
 * static Noto Sans Bengali in BOTH weights (Satori's built-in font
 * is Latin-only, so without these every Bengali team name rendered
 * as boxes), the bundled font files must be genuine full TTFs, and
 * a font-load failure must degrade to "no fonts" — never a throw —
 * so the card keeps its "renders, never errors" contract.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildOgFonts, OG_FONT_FAMILY } from '../app/live/[matchId]/ogFonts';

const fontPath = (name: string) =>
  fileURLToPath(new URL(`../app/live/[matchId]/fonts/${name}`, import.meta.url));

function readFontArrayBuffer(name: string): ArrayBuffer {
  const buf = readFileSync(fontPath(name));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

function isTtf(data: ArrayBuffer): boolean {
  const b = new Uint8Array(data);
  return b[0] === 0x00 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00;
}

describe('bundled Noto Sans Bengali font files', () => {
  it('are genuine, reasonably sized TTFs on disk', () => {
    for (const name of ['NotoSansBengali-Regular.ttf', 'NotoSansBengali-Bold.ttf']) {
      const data = readFontArrayBuffer(name);
      expect(isTtf(data)).toBe(true);
      expect(data.byteLength).toBeGreaterThan(100_000);
      expect(data.byteLength).toBeLessThan(400_000);
    }
  });
});

describe('buildOgFonts', () => {
  it('supplies Noto Sans Bengali at weights 400 and 700 for the ImageResponse fonts array', () => {
    const regular = readFontArrayBuffer('NotoSansBengali-Regular.ttf');
    const bold = readFontArrayBuffer('NotoSansBengali-Bold.ttf');
    const fonts = buildOgFonts(regular, bold);
    expect(fonts).toHaveLength(2);
    expect(fonts[0]).toMatchObject({ name: 'Noto Sans Bengali', weight: 400, style: 'normal' });
    expect(fonts[1]).toMatchObject({ name: 'Noto Sans Bengali', weight: 700, style: 'normal' });
    expect(fonts[0].data).toBe(regular);
    expect(fonts[1].data).toBe(bold);
  });

  it('the card font-family stack leads with the loaded Bengali face', () => {
    expect(OG_FONT_FAMILY.startsWith("'Noto Sans Bengali'")).toBe(true);
  });
});

describe('loadOgFonts', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  // The loader is dual-transport (v2.2.30 build-gate fix): http(s) asset
  // URLs go through fetch (edge runtime); file:// URLs are read from
  // disk (Node runtime — fetch cannot read file:// and the original
  // fetch-only loader silently degraded to zero fonts, failing the
  // build prerender). In this Node test environment the disk transport
  // is the one exercised, against the real bundled TTFs.
  it('loads both weights from the bundled assets and caches them at module level', async () => {
    const { loadOgFonts } = await import('../app/live/[matchId]/ogFonts');
    const fonts = await loadOgFonts();
    expect(fonts).toHaveLength(2);
    expect(fonts.map((f) => f.weight)).toEqual([400, 700]);
    expect(fonts.every((f) => f.name === 'Noto Sans Bengali' && isTtf(f.data))).toBe(true);

    // Second call serves the module-level cache — no re-read.
    const again = await loadOgFonts();
    expect(again).toBe(fonts);
  });

  it('degrades to an empty font list (never throws) when the assets cannot be read', async () => {
    vi.doMock('node:fs/promises', () => ({
      readFile: async () => {
        throw new Error('asset missing');
      },
    }));
    const { loadOgFonts } = await import('../app/live/[matchId]/ogFonts');
    await expect(loadOgFonts()).resolves.toEqual([]);
    vi.doUnmock('node:fs/promises');
  });
});
