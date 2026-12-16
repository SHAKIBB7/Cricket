import type { RawPlaceCandidate } from './SmartGroundDetectionService';

/**
 * Free OpenStreetMap ground-name provider (2026-12-14).
 *
 * Why: Google Places naming depends on a Maps API key + Cloud billing.
 * TAIMUR's phone detected coordinates fine but the name fell back to
 * "Unnamed Ground" 113 m from Narshingdi Jela Stadium. OSM needs no key
 * and no card, so naming works for every user.
 *
 * Sources (both free, fair-use):
 *  - Overpass API: one bounded nearby query (stadium/pitch/sports centre/
 *    park/school/university/marketplace) within the search radius.
 *  - Nominatim search: bounded viewbox text search ("stadium", then
 *    "school" / "playground" only if nothing was found). Verified live
 *    2026-12-14 at 23.9329,90.7097 -> "Narshingdi Jela Stadium" (113 m).
 *  - Nominatim reverse: locality fallback name.
 *
 * Overpass public instances can be slow/flaky, so every request has a
 * hard timeout, a mirror fallback, and results are cached per rounded
 * coordinates for the session. Failures degrade to the next provider;
 * nothing here can hang ground detection.
 *
 * Privacy: coordinates are sent to OSM only when the user runs Auto-GPS
 * (same trigger that previously sent them to Google).
 */

export const OSM_SEARCH_RADIUS_METERS = 2500;

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const NOMINATIM_BASE = 'https://nominatim.openstreetmap.org';

const OVERPASS_TIMEOUT_MS = 9000;
const OVERPASS_MIRROR_TIMEOUT_MS = 6000;
const NOMINATIM_TIMEOUT_MS = 6000;

export type OsmFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface OsmNearbyResult {
  candidates: RawPlaceCandidate[];
  /** true when at least one OSM endpoint answered (even with zero results) */
  responded: boolean;
}

interface CacheEntry {
  at: number;
  result: OsmNearbyResult;
}
const nearbyCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 10 * 60 * 1000;

export function clearOsmGroundCache(): void {
  nearbyCache.clear();
}

function cacheKey(lat: number, lng: number, radius: number): string {
  // ~110 m grid: repeat taps at the same ground reuse one OSM round-trip.
  return `${lat.toFixed(3)},${lng.toFixed(3)},${radius}`;
}

async function fetchWithTimeout(
  fetchFn: OsmFetchFn,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
  try {
    return await fetchFn(url, { ...init, signal: controller?.signal });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Bug Hunt 8 T7: the timeout must cover the BODY read too —
 * clearing the timer when headers arrived let a stalled
 * res.json() hang detection forever. The abort signal stays
 * armed until the JSON settles; a body that never settles
 * rejects via the race even if the fetch impl ignores abort.
 */
async function fetchJsonWithTimeout(
  fetchFn: OsmFetchFn,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<{ ok: boolean; json: unknown }> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller?.abort();
      reject(new Error('OSM request timed out'));
    }, timeoutMs);
  });
  try {
    const res = await Promise.race([
      fetchFn(url, { ...init, signal: controller?.signal }),
      timeout,
    ]);
    if (!res.ok) return { ok: false, json: undefined };
    const json = await Promise.race([res.json(), timeout]);
    return { ok: true, json };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Stadium-specific clauses first so dense areas cannot crowd stadiums out. */
export function buildOverpassQuery(lat: number, lng: number, radiusMeters: number): string {
  const around = `around:${radiusMeters},${lat},${lng}`;
  return [
    '[out:json][timeout:20];',
    '(',
    `nwr["leisure"~"^(stadium|pitch|sports_centre)$"](${around});`,
    `nwr["leisure"~"^(park|playground|common)$"]["name"](${around});`,
    `nwr["amenity"~"^(school|university|college|marketplace)$"]["name"](${around});`,
    ');',
    'out center tags 80;',
  ].join('');
}

// E: per-element guards — one malformed element (non-string
// name, NaN/out-of-range coords) must skip, never kill the batch
// or install a 0,0 candidate.
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const strField = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';
const coordsInRange = (lat: unknown, lng: unknown): boolean =>
  typeof lat === 'number' &&
  typeof lng === 'number' &&
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  Math.abs(lat) <= 90 &&
  Math.abs(lng) <= 180;

function osmTypes(tags: Record<string, string>): string[] {
  const types: string[] = [];
  if (tags.leisure) types.push(`osm:leisure=${tags.leisure}`);
  if (tags.amenity) types.push(`osm:amenity=${tags.amenity}`);
  if (tags.sport) types.push(`sport=${tags.sport}`);
  if (tags.leisure === 'stadium') types.push('stadium');
  if (tags.amenity === 'school' || tags.amenity === 'college') types.push('school');
  if (tags.amenity === 'university') types.push('university');
  if (tags.leisure === 'park') types.push('park');
  return types;
}

export function parseOverpassElements(json: unknown): RawPlaceCandidate[] {
  const elements = (json as { elements?: unknown[] })?.elements;
  if (!Array.isArray(elements)) return [];
  const out: RawPlaceCandidate[] = [];
  for (const el of elements) {
    if (!isRecord(el)) continue;
    const rawTags = isRecord(el.tags) ? el.tags : {};
    const tags: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawTags)) {
      if (typeof v === 'string') tags[k] = v.slice(0, 200);
    }
    const name = strField(tags['name:en'] || tags.name, 120);
    if (!name) continue;
    const center = isRecord(el.center) ? el.center : {};
    const lat = center.lat ?? el.lat;
    const lng = center.lon ?? el.lon;
    if (!coordsInRange(lat, lng)) continue;
    out.push({
      name,
      latitude: lat as number,
      longitude: lng as number,
      address: strField(tags['addr:full'] || tags['addr:street'], 300) || undefined,
      types: osmTypes(tags),
      provider: 'OSM',
      osmId:
        (typeof el.type === 'string' || typeof el.type === 'number') &&
        (typeof el.id === 'string' || typeof el.id === 'number')
          ? `${el.type}/${el.id}`
          : undefined,
    });
  }
  return out;
}

export function parseNominatimSearch(json: unknown): RawPlaceCandidate[] {
  if (!Array.isArray(json)) return [];
  const out: RawPlaceCandidate[] = [];
  for (const item of json) {
    if (!isRecord(item)) continue;
    const name = strField(item.name, 120);
    // E: Number('') is 0 — an empty coord string must not become
    // a candidate at 0,0.
    const lat =
      typeof item.lat === 'string' && item.lat.trim() !== ''
        ? Number(item.lat)
        : NaN;
    const lng =
      typeof item.lon === 'string' && item.lon.trim() !== ''
        ? Number(item.lon)
        : NaN;
    if (!name || !coordsInRange(lat, lng)) continue;
    const tags: Record<string, string> = {};
    // Nominatim class/type e.g. leisure/pitch, amenity/school
    if (item.class === 'leisure' && item.type) tags.leisure = String(item.type);
    if (item.class === 'amenity' && item.type) tags.amenity = String(item.type);
    if (item.type === 'stadium') tags.leisure = 'stadium';
    out.push({
      name,
      latitude: lat,
      longitude: lng,
      address: strField(item.display_name, 300) || undefined,
      types: osmTypes(tags),
      provider: 'OSM',
      osmId:
        (typeof item.osm_type === 'string' || typeof item.osm_type === 'number') &&
        (typeof item.osm_id === 'string' || typeof item.osm_id === 'number')
          ? `${item.osm_type}/${item.osm_id}`
          : undefined,
    });
  }
  return out;
}

/** Locality from a Nominatim reverse response (English names requested). */
export function parseNominatimLocality(json: unknown): string | undefined {
  const rawAddress = (json as { address?: unknown })?.address;
  if (!isRecord(rawAddress)) return undefined;
  const address: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawAddress)) {
    if (typeof v === 'string') address[k] = v.slice(0, 120);
  }
  // Bug Hunt 8 W6: most-specific locality first, incl. the
  // hamlet/municipality/city_district/quarter levels Nominatim
  // returns for Bangladeshi addresses.
  const pick =
    address.quarter ||
    address.neighbourhood ||
    address.suburb ||
    address.hamlet ||
    address.village ||
    address.city_district ||
    address.town ||
    address.municipality ||
    address.city ||
    address.county ||
    address.state_district ||
    address.state;
  const trimmed = pick?.trim();
  return trimmed || undefined;
}

async function overpassNearby(
  fetchFn: OsmFetchFn,
  lat: number,
  lng: number,
  radiusMeters: number
): Promise<OsmNearbyResult> {
  const query = buildOverpassQuery(lat, lng, radiusMeters);
  for (let i = 0; i < OVERPASS_ENDPOINTS.length; i++) {
    try {
      const res = await fetchJsonWithTimeout(
        fetchFn,
        OVERPASS_ENDPOINTS[i],
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `data=${encodeURIComponent(query)}`,
        },
        i === 0 ? OVERPASS_TIMEOUT_MS : OVERPASS_MIRROR_TIMEOUT_MS
      );
      if (!res.ok) continue;
      return { candidates: parseOverpassElements(res.json), responded: true };
    } catch {
      // timeout / network / bad JSON -> try mirror, then give up quietly
    }
  }
  return { candidates: [], responded: false };
}

async function nominatimSearch(
  fetchFn: OsmFetchFn,
  term: string,
  lat: number,
  lng: number,
  radiusMeters: number
): Promise<OsmNearbyResult> {
  const dLat = radiusMeters / 111_320;
  const dLng = radiusMeters / (111_320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const viewbox = `${lng - dLng},${lat + dLat},${lng + dLng},${lat - dLat}`;
  const params = new URLSearchParams({
    q: term,
    format: 'jsonv2',
    limit: '10',
    viewbox,
    bounded: '1',
    addressdetails: '0',
  });
  try {
    const res = await fetchJsonWithTimeout(
      fetchFn,
      `${NOMINATIM_BASE}/search?${params.toString()}`,
      { headers: { 'Accept-Language': 'en' } },
      NOMINATIM_TIMEOUT_MS
    );
    if (!res.ok) return { candidates: [], responded: false };
    return { candidates: parseNominatimSearch(res.json), responded: true };
  } catch {
    return { candidates: [], responded: false };
  }
}

function dedupe(candidates: RawPlaceCandidate[]): RawPlaceCandidate[] {
  const seen = new Set<string>();
  const out: RawPlaceCandidate[] = [];
  for (const c of candidates) {
    const key = c.osmId || `${c.name.toLowerCase()}@${c.latitude.toFixed(4)},${c.longitude.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

/**
 * Nearby OSM candidates. Overpass (one bounded query) and a Nominatim
 * "stadium" search run together; school/playground searches only run if
 * both came back empty, keeping request count bounded (fair use).
 */
export async function fetchOsmNearbyCandidates(
  lat: number,
  lng: number,
  radiusMeters: number = OSM_SEARCH_RADIUS_METERS,
  fetchFn: OsmFetchFn = (url, init) => fetch(url, init)
): Promise<OsmNearbyResult> {
  const key = cacheKey(lat, lng, radiusMeters);
  const cached = nearbyCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.result;

  const [overpass, stadiumSearch] = await Promise.all([
    overpassNearby(fetchFn, lat, lng, radiusMeters),
    nominatimSearch(fetchFn, 'stadium', lat, lng, radiusMeters),
  ]);

  let candidates = dedupe([...overpass.candidates, ...stadiumSearch.candidates]);
  let responded = overpass.responded || stadiumSearch.responded;
  // Bug Hunt 8 T6: track completeness — an EMPTY result from a
  // partial failure (Overpass down, Nominatim empty) must not
  // be cached for 10 minutes, hiding a stadium that appears
  // when the provider recovers.
  let complete = overpass.responded && stadiumSearch.responded;

  if (candidates.length === 0) {
    for (const term of ['school', 'playground']) {
      const extra = await nominatimSearch(fetchFn, term, lat, lng, radiusMeters);
      responded = responded || extra.responded;
      complete = complete && extra.responded;
      candidates = dedupe([...candidates, ...extra.candidates]);
      if (candidates.length > 0) break;
    }
  }

  const result: OsmNearbyResult = { candidates, responded };
  if (responded && (candidates.length > 0 || complete)) {
    nearbyCache.set(key, { at: Date.now(), result });
  }
  return result;
}

/** Locality name via Nominatim reverse geocode; undefined on any failure. */
export async function fetchOsmLocality(
  lat: number,
  lng: number,
  fetchFn: OsmFetchFn = (url, init) => fetch(url, init)
): Promise<string | undefined> {
  const params = new URLSearchParams({
    format: 'jsonv2',
    lat: String(lat),
    lon: String(lng),
    zoom: '14',
    addressdetails: '1',
  });
  try {
    const res = await fetchJsonWithTimeout(
      fetchFn,
      `${NOMINATIM_BASE}/reverse?${params.toString()}`,
      { headers: { 'Accept-Language': 'en' } },
      NOMINATIM_TIMEOUT_MS
    );
    if (!res.ok) return undefined;
    return parseNominatimLocality(res.json);
  } catch {
    return undefined;
  }
}
