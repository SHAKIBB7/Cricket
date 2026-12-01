/**
 * Twitter card image for /live/{matchId} — the same dynamic share
 * card as opengraph-image.tsx (the root layout's static twitter
 * image would otherwise win for this route). Segment config is
 * declared literally here because Next parses it statically; the
 * renderer itself is shared with the OG route.
 */

import OgImage, { generateStaticParams as ogStaticParams } from './opengraph-image';

export const alt = 'Cricket Scorer Pro — Live Match';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export const revalidate = 30;

export function generateStaticParams() {
  return ogStaticParams();
}

export default OgImage;
