/**
 * Live improvement programme Phase 1 (2026-12-01) — share card data.
 *
 * Pins for liveOgCard: the Firestore REST URL shape, the typed-value
 * parser (live doc → score lines + headline; completed doc → result
 * text), and the graceful degradation of fetchLiveOgCard (HTTP
 * error / network throw / malformed payload → generic card).
 */
import { describe, it, expect, vi } from 'vitest';
import {
  GENERIC_OG_CARD,
  fetchLiveOgCard,
  firestoreLiveDocUrl,
  parseFirestoreLiveDoc,
} from '../infrastructure/live/liveOgCard';

const s = (v: string) => ({ stringValue: v });
const i = (v: number) => ({ integerValue: String(v) });
const map = (fields: Record<string, unknown>) => ({ mapValue: { fields } });
const arr = (values: unknown[]) => ({ arrayValue: { values } });

function liveDocJson() {
  return {
    name: 'projects/cricket-proo/databases/(default)/documents/live_matches/m1',
    fields: {
      teamA: s('SULTANPUR'),
      teamB: s('HUNGRY XI'),
      status: s('live'),
      tournamentName: s('NARSINGDI TOPY'),
      statusLine: s('SULTANPUR 87/3 (4.3 ov) · CRR 19.33'),
      resultText: { nullValue: null },
      innings: arr([
        map({
          team: s('SULTANPUR'),
          runs: i(87),
          wickets: i(3),
          oversText: s('4.3'),
        }),
      ]),
    },
  };
}

describe('firestoreLiveDocUrl', () => {
  it('targets the public live_matches document with the web key', () => {
    const url = firestoreLiveDocUrl('cricket-proo', 'KEY123', 'match/1');
    expect(url).toContain('projects/cricket-proo');
    expect(url).toContain('documents/live_matches/match%2F1');
    expect(url).toContain('key=KEY123');
  });
});

describe('parseFirestoreLiveDoc', () => {
  it('builds score lines and the live headline from a live doc', () => {
    const card = parseFirestoreLiveDoc(liveDocJson());
    expect(card?.found).toBe(true);
    expect(card?.isLive).toBe(true);
    expect(card?.teamA).toBe('SULTANPUR');
    expect(card?.scoreA).toBe('87-3 (4.3)');
    expect(card?.scoreB).toBeNull(); // HUNGRY XI yet to bat
    expect(card?.headline).toContain('87/3');
    expect(card?.tournamentName).toBe('NARSINGDI TOPY');
  });

  it('uses the result text once the match is completed', () => {
    const json: any = liveDocJson();
    json.fields.status = s('completed');
    json.fields.resultText = s('SULTANPUR won by 12 runs');
    json.fields.innings = arr([
      map({ team: s('SULTANPUR'), runs: i(120), wickets: i(8), oversText: s('6') }),
      map({ team: s('HUNGRY XI'), runs: i(108), wickets: i(9), oversText: s('6') }),
    ]);
    const card = parseFirestoreLiveDoc(json);
    expect(card?.isLive).toBe(false);
    expect(card?.headline).toBe('SULTANPUR won by 12 runs');
    expect(card?.scoreA).toBe('120-8 (6)');
    expect(card?.scoreB).toBe('108-9 (6)');
  });

  it('Bug Hunt 4 C-LOW-4: identical team names fall back to innings order — both real scores, not the first innings twice', () => {
    const json = {
      fields: {
        teamA: s('TIGERS'),
        teamB: s('TIGERS'),
        status: s('live'),
        statusLine: s('TIGERS 150/2 (15.0 ov)'),
        innings: arr([
          map({ team: s('TIGERS'), runs: i(100), wickets: i(4), oversText: s('20.0') }),
          map({ team: s('TIGERS'), runs: i(150), wickets: i(2), oversText: s('15.0') }),
        ]),
      },
    };
    const card = parseFirestoreLiveDoc(json);
    expect(card?.found).toBe(true);
    expect(card?.scoreA).toBe('100-4 (20.0)');
    expect(card?.scoreB).toBe('150-2 (15.0)');
  });

  it('Bug Hunt 5 C5-7: a malformed innings claims no slot — same-name attribution falls through to the valid innings', () => {
    const json = {
      fields: {
        teamA: s('TIGERS'),
        teamB: s('TIGERS'),
        status: s('live'),
        statusLine: s('TIGERS 150/2 (15.0 ov)'),
        innings: arr([
          map({ team: s('TIGERS') }), // malformed: no runs/wickets
          map({ team: s('TIGERS'), runs: i(150), wickets: i(2), oversText: s('15.0') }),
        ]),
      },
    };
    const card = parseFirestoreLiveDoc(json);
    expect(card?.found).toBe(true);
    // The old claim-before-format behaviour rendered scoreA blank
    // and put the one valid innings under scoreB. Now the valid
    // innings is claimed by the first row…
    expect(card?.scoreA).toBe('150-2 (15.0)');
    // …and no valid innings remains for the second row.
    expect(card?.scoreB).toBeNull();
  });

  it('rejects payloads without the fields envelope or team names', () => {
    expect(parseFirestoreLiveDoc(null)).toBeNull();
    expect(parseFirestoreLiveDoc({})).toBeNull();
    expect(parseFirestoreLiveDoc({ fields: { teamA: s('A') } })).toBeNull();
    expect(parseFirestoreLiveDoc('nope')).toBeNull();
  });
});

describe('fetchLiveOgCard — graceful degradation', () => {
  it('returns the parsed card on a 200 response', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: Record<string, unknown>) => ({
      ok: true,
      json: async () => liveDocJson(),
    }));
    const card = await fetchLiveOgCard('m1', fetcher as any);
    expect(card.found).toBe(true);
    expect(card.scoreA).toBe('87-3 (4.3)');
    // The fetch is asked to revalidate at 30s (near-live previews).
    expect(fetcher.mock.calls[0][1]).toMatchObject({ next: { revalidate: 30 } });
  });

  it('falls back to the generic card on HTTP errors and network throws', async () => {
    const httpErr = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
    expect(await fetchLiveOgCard('gone', httpErr as any)).toEqual(GENERIC_OG_CARD);

    const boom = vi.fn(async () => {
      throw new Error('network down');
    });
    expect(await fetchLiveOgCard('gone', boom as any)).toEqual(GENERIC_OG_CARD);
  });
});
