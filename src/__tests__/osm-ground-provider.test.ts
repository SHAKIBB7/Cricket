/**
 * OSM ground-name provider pins (2026-12-14).
 *
 * Owner evidence: phone at 23.9329,90.7097 (±13 m) got coordinates but
 * "Unnamed Ground", 113 m from Narshingdi Jela Stadium (OSM leisure=pitch).
 * Google Places naming depends on key+billing; the free OSM provider
 * (Overpass + Nominatim) must name the ground without either.
 * All network is mocked — no live dependency in CI.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  buildOverpassQuery,
  parseOverpassElements,
  parseNominatimSearch,
  parseNominatimLocality,
  fetchOsmNearbyCandidates,
  fetchOsmLocality,
  clearOsmGroundCache,
  OSM_SEARCH_RADIUS_METERS,
} from '@/infrastructure/maps/OsmGroundProvider';
import {
  SmartGroundDetectionService,
  DEFAULT_SMART_DETECTION_CONFIG,
} from '@/infrastructure/maps/SmartGroundDetectionService';

const TAIMUR = { lat: 23.9329, lng: 90.7097 };

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    json: async () => body,
  } as Response;
}

beforeEach(() => {
  clearOsmGroundCache();
});

describe('Overpass query building', () => {
  it('is stadium-first, bounded, and carries the radius/coords', () => {
    const q = buildOverpassQuery(TAIMUR.lat, TAIMUR.lng, OSM_SEARCH_RADIUS_METERS);
    expect(q).toContain('around:2500,23.9329,90.7097');
    expect(q.indexOf('stadium|pitch|sports_centre')).toBeLessThan(q.indexOf('school'));
    expect(q).toContain('out center tags 80');
  });
});

describe('OSM parsing + classification', () => {
  it('parses Overpass way centre + tags, preferring name:en', () => {
    const candidates = parseOverpassElements({
      elements: [
        {
          type: 'way',
          id: 1,
          center: { lat: 23.9339, lon: 90.7107 },
          tags: { name: 'নরসিংদী জেলা স্টেডিয়াম', 'name:en': 'Narshingdi Jela Stadium', leisure: 'pitch' },
        },
        { type: 'node', id: 2, lat: 23.94, lon: 90.71, tags: { leisure: 'pitch' } },
      ],
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].name).toBe('Narshingdi Jela Stadium');
    expect(candidates[0].provider).toBe('OSM');
    expect(candidates[0].types).toContain('osm:leisure=pitch');
    // Stadium keyword in name -> top category despite pitch tagging.
    expect(
      SmartGroundDetectionService.classifyPlace(candidates[0].name, candidates[0].types).category
    ).toBe('CRICKET_STADIUM');
  });

  it('classifies an unnamed-keyword OSM pitch as a sports facility', () => {
    const { category, relevance } = SmartGroundDetectionService.classifyPlace('Riverside Field', [
      'osm:leisure=pitch',
    ]);
    expect(category).toBe('SPORTS_FACILITY');
    expect(relevance).toBe(0.9);
  });

  it('parses Nominatim search + reverse locality', () => {
    const found = parseNominatimSearch([
      {
        name: 'Narshingdi Jela Stadium',
        lat: '23.9339',
        lon: '90.7107',
        class: 'leisure',
        type: 'pitch',
        osm_type: 'way',
        osm_id: 42,
        display_name: 'Narshingdi Jela Stadium, Judge Court Road, Narsingdi',
      },
      { name: '', lat: '23.9', lon: '90.7' },
    ]);
    expect(found).toHaveLength(1);
    expect(found[0].osmId).toBe('way/42');

    expect(
      parseNominatimLocality({ address: { road: 'Judge Court Road', city: 'Narsingdi', state: 'Dhaka Division' } })
    ).toBe('Narsingdi');
    expect(parseNominatimLocality({})).toBeUndefined();
  });
});

describe('provider fallback order (mocked fetch)', () => {
  it('merges Overpass + Nominatim stadium search and dedupes by OSM id', async () => {
    const stadium = {
      name: 'Narshingdi Jela Stadium',
      latitude: 23.9339,
      longitude: 90.7107,
    };
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes('overpass')) {
        return jsonResponse({
          elements: [
            { type: 'way', id: 42, center: { lat: stadium.latitude, lon: stadium.longitude }, tags: { name: stadium.name, leisure: 'pitch' } },
          ],
        });
      }
      return jsonResponse([
        { name: stadium.name, lat: String(stadium.latitude), lon: String(stadium.longitude), class: 'leisure', type: 'pitch', osm_type: 'way', osm_id: 42 },
      ]);
    });
    const result = await fetchOsmNearbyCandidates(TAIMUR.lat, TAIMUR.lng, 2500, fetchFn as never);
    expect(result.responded).toBe(true);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].name).toBe('Narshingdi Jela Stadium');
  });

  it('falls back to Nominatim school search when Overpass fails and stadium search is empty', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes('overpass')) throw new Error('timeout');
      if (url.includes('q=stadium')) return jsonResponse([]);
      if (url.includes('q=school')) {
        return jsonResponse([
          { name: 'Narsingdi Pilot High School', lat: '23.95', lon: '90.72', class: 'amenity', type: 'school', osm_type: 'way', osm_id: 7 },
        ]);
      }
      return jsonResponse([]);
    });
    const result = await fetchOsmNearbyCandidates(TAIMUR.lat, TAIMUR.lng, 2500, fetchFn as never);
    expect(result.responded).toBe(true);
    expect(result.candidates.map((c) => c.name)).toEqual(['Narsingdi Pilot High School']);
  });

  it('reports not-responded when every OSM endpoint fails (no hang, no throw)', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('network down');
    });
    const result = await fetchOsmNearbyCandidates(TAIMUR.lat, TAIMUR.lng, 2500, fetchFn as never);
    expect(result).toEqual({ candidates: [], responded: false });
  });

  it('caches per rounded coordinates within the session', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.includes('overpass')
        ? jsonResponse({ elements: [] })
        : jsonResponse([
            { name: 'Narshingdi Jela Stadium', lat: '23.9339', lon: '90.7107', class: 'leisure', type: 'pitch', osm_type: 'way', osm_id: 42 },
          ])
    );
    await fetchOsmNearbyCandidates(TAIMUR.lat, TAIMUR.lng, 2500, fetchFn as never);
    const callsAfterFirst = fetchFn.mock.calls.length;
    const second = await fetchOsmNearbyCandidates(TAIMUR.lat + 0.0002, TAIMUR.lng, 2500, fetchFn as never);
    expect(fetchFn.mock.calls.length).toBe(callsAfterFirst);
    expect(second.candidates[0].name).toBe('Narshingdi Jela Stadium');
  });

  it('reverse locality degrades to undefined on failure', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('down');
    });
    await expect(fetchOsmLocality(TAIMUR.lat, TAIMUR.lng, fetchFn as never)).resolves.toBeUndefined();
  });
});

describe('stadium radius/confidence geometry', () => {
  it('a stadium at 1.4 km now clears the 0.60 threshold (was rejected beyond ~890 m)', () => {
    const score = SmartGroundDetectionService.calculateConfidenceScore(1.0, 1400, 13, 'CRICKET_STADIUM');
    expect(score).toBeGreaterThanOrEqual(0.6);
  });

  it('evaluateCandidates picks the stadium 113 m away (TAIMUR coordinates)', async () => {
    const result = await SmartGroundDetectionService.evaluateCandidatesProgressively(
      TAIMUR.lat,
      TAIMUR.lng,
      13,
      [
        {
          name: 'Narshingdi Jela Stadium',
          latitude: 23.9339,
          longitude: 90.7107,
          types: ['osm:leisure=pitch'],
          provider: 'OSM',
          osmId: 'way/42',
        },
        {
          name: 'R.S Standard School',
          latitude: 23.9369,
          longitude: 90.7127,
          types: ['school'],
          provider: 'OSM',
        },
      ],
      DEFAULT_SMART_DETECTION_CONFIG,
      'SUCCESS'
    );
    expect(result.ground.name).toBe('Narshingdi Jela Stadium');
    expect(result.isProvisional).toBe(false);
  });

  it('evaluateCandidates picks a named stadium ~1.4 km away (Sher-e-Bangla style fixture)', async () => {
    // Playing spot ~1.4 km south of a stadium fixture point.
    const result = await SmartGroundDetectionService.evaluateCandidatesProgressively(
      23.7943,
      90.3636,
      15,
      [
        {
          name: 'Sher-e-Bangla National Cricket Stadium',
          latitude: 23.8069,
          longitude: 90.3636,
          types: ['osm:leisure=stadium', 'stadium', 'sport=cricket'],
          provider: 'OSM',
        },
      ],
      DEFAULT_SMART_DETECTION_CONFIG,
      'SUCCESS'
    );
    expect(result.ground.name).toBe('Sher-e-Bangla National Cricket Stadium');
  });
});
