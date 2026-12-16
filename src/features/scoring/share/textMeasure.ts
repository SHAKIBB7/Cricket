/**
 * Shared canvas text measurement for share cards. Extracted
 * 2026-12-16: ScoreShareCard needed ProfileShareCard's
 * grapheme-aware truncation, but ProfileShareCard already
 * imports SHARE_CARD_COLORS from ScoreShareCard — the mutual
 * import created a module cycle that broke prerendering.
 */

/** Rough text width for layout flow (Inter-like averages). */
export function estTextWidth(text: string, fontSize: number, weight = 600): number {
  let units = 0;
  // E: measure grapheme clusters, not code points — a Bengali
  // conjunct (ক্ষ = ক+্+ষ) renders as one glyph; counting code
  // points tripled BN name widths and truncated them too early.
  const segmenter =
    typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
      : null;
  const clusters = segmenter
    ? [...segmenter.segment(text)].map((seg) => seg.segment)
    : [...text];
  for (const cluster of clusters) {
    const ch = [...cluster][0] ?? '';
    if (ch === ' ') units += 0.3;
    else if (ch === '•') units += 0.32;
    else if (ch === '★') units += 0.72;
    else if (ch >= '0' && ch <= '9') units += 0.60;
    // Bug Hunt 8 H8: wide caps measured honestly — M/W at the
    // flat 0.69 underestimated and the hero box overlapped.
    else if (ch === 'W') units += 1.02;
    else if (ch === 'M') units += 0.92;
    else if (ch === 'I') units += 0.34;
    else if (ch === 'J') units += 0.5;
    else if (ch >= 'A' && ch <= 'Z') units += 0.72;
    else if (ch === 'w') units += 0.86;
    else if (ch === 'm') units += 0.94;
    else if (ch === 'i' || ch === 'l') units += 0.28;
    else if (ch === '=') units += 0.58;
    else if (ch === '%') units += 0.85;
    else units += 0.54;
  }
  const weightFactor = weight >= 800 ? 1.06 : weight >= 700 ? 1.03 : 1;
  return units * fontSize * weightFactor;
}

export function truncateToWidth(text: string, fontSize: number, weight: number, maxWidth: number): string {
  if (estTextWidth(text, fontSize, weight) <= maxWidth) return text;
  // E: truncate on grapheme boundaries — slicing code points
  // split Bengali conjuncts and ZWJ emoji mid-cluster.
  const segmenter =
    typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
      : null;
  const clusters = segmenter
    ? [...segmenter.segment(text)].map((seg) => seg.segment)
    : [...text];
  while (
    clusters.length > 1 &&
    estTextWidth(`${clusters.join('')}…`, fontSize, weight) > maxWidth
  ) {
    clusters.pop();
  }
  return `${clusters.join('').trimEnd()}…`;
}

