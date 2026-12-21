/**
 * Builds the public LiveMatchSnapshot from the scorer's local match
 * state (MatchScorecard + DomainEvents). Pure and synchronous — the
 * publish layer adds ownerUid/updatedAtMs, the viewer renders the
 * snapshot as-is.
 */

import type { DismissalType, DomainEvent, InningsData, MatchScorecard } from '../cricket/types';
import { ballFeedText, ballScoredPayload, ballToken, isBallScored } from './ballText';
import type {
  LiveBatterLine,
  LiveBatterOvers,
  LiveBowlerLine,
  LiveCurrentState,
  LiveFeedItem,
  LiveInningsSummary,
  LiveKeyMoment,
  LiveMatchSnapshot,
  LiveOverSummary,
  LivePointsTableRow,
  LiveSquads,
  LiveWagonBatter,
} from './types';
import { predictChaseWinPct, predictInnings1WinPct } from './winPredictor';
import {
  buildCommentary,
  bowlerRetiredHurtCommentary,
  type CommentaryBallContext,
  type CommentaryBallPayload,
  type CommentaryKind,
} from './commentary';
import { isBowlerCredited } from '../cricket/dismissals';
import { cleanPlayerName, playerNameKey } from '../cricket/formatters';
import { aggregateWagonByBatter } from '../cricket/wagonWheel';
import { getBattedPlayers, getDidNotBatNames } from '../cricket/battingCard';
import { teamPlayerNames } from '../teams/playerIdentity';

const round2 = (n: number): number => Math.round(n * 100) / 100;

/* ------------------------------------------------------------------ */
/* Wave P (audit #21): per-ball feed/commentary derivation cache.    */
/*                                                                    */
/* buildLiveSnapshot re-derives the whole ball-by-ball feed and the */
/* EN+BN commentary from the full event log on EVERY publish —      */
/* O(n) string work per publish, O(n²) across a match, for output   */
/* that is almost entirely append-only. The string-heavy per-ball   */
/* derivations are therefore cached at module (session) level:      */
/*                                                                    */
/*  - Feed text + token: pure functions of ONE event's payload —    */
/*    keyed by eventId + a payload fingerprint.                     */
/*  - Commentary: a pure function of (payload, after-ball context), */
/*    and the context is a pure function of the event PREFIX — so   */
/*    the key adds a rolling prefix hash over the fingerprints of   */
/*    every earlier event in the log. An in-place edit (Wave Y2:    */
/*    edits replace a BALL_SCORED payload under the SAME eventId)   */
/*    changes that event's fingerprint AND every later prefix hash, */
/*    so the edited ball and everything downstream recompute,       */
/*    while an append leaves every earlier key untouched. The last  */
/*    ball's key also carries the innings-complete flag, because    */
/*    the closing summary line attaches to it.                      */
/*                                                                    */
/* The fingerprint is a dual-lane numeric hash over EXACTLY the     */
/* payload fields the three cached derivations (ballFeedText,       */
/* ballToken, buildCommentary via replayDetail's context walk)      */
/* read — listed explicitly in eventCacheFingerprint below. A       */
/* JSON.stringify fingerprint was measured and rejected: it costs   */
/* more than the string generation it saves. CONTRACT: if any of    */
/* those derivations starts reading a new payload field, add the    */
/* field to the fingerprint in the same change.                     */
/*                                                                    */
/* The scoreboard portion of the snapshot is NEVER cached — it is   */
/* rebuilt from the replayed scorecard state on every call, exactly */
/* as before. Cache values are treated as immutable. A fingerprint  */
/* collision can only produce a stale TEXT line (the score itself   */
/* is uncached); two independent 32-bit lanes make that             */
/* vanishingly unlikely.                                            */
/* ------------------------------------------------------------------ */

function mixStr(h: number, s: string): number {
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h;
}
function mixNum(h: number, n: number): number {
  return Math.imul(h ^ (n | 0), 16777619);
}
function mixNumB(h: number, n: number): number {
  return Math.imul(h ^ (n | 0), 2654435761);
}
function mixStrB(h: number, s: string): number {
  for (let i = s.length - 1; i >= 0; i--) {
    h = Math.imul(h ^ s.charCodeAt(i), 2654435761);
  }
  return h;
}

/** One field, both lanes: a presence tag, then the value. */
function mixField(h: { a: number; b: number }, value: unknown): void {
  if (typeof value === 'number' && Number.isFinite(value)) {
    h.a = mixNum(h.a, 11); h.b = mixNumB(h.b, 11);
    h.a = mixNum(h.a, value); h.b = mixNumB(h.b, value);
  } else if (typeof value === 'string') {
    h.a = mixNum(h.a, 22); h.b = mixNumB(h.b, 22);
    h.a = mixStr(h.a, value); h.b = mixStrB(h.b, value);
  } else if (typeof value === 'boolean') {
    h.a = mixNum(h.a, value ? 33 : 34); h.b = mixNumB(h.b, value ? 33 : 34);
  } else {
    h.a = mixNum(h.a, 44); h.b = mixNumB(h.b, 44);
  }
}

/**
 * The cache fingerprint of one event — see the contract above.
 * Covers: the feed/token reads (isWicket, dismissalType,
 * dismissedBatter, striker, bowler, isWide, totalRunsGained,
 * runsScored, isNoBall, isByes, isLegByes); the commentary reads
 * (the same, plus ballInput.* and the score/wickets stamps); and
 * the context-walk reads that shape later balls' contexts
 * (isLegalBall, overNumber, inningsNumber, the player-id stamps,
 * and PENALTY_AWARDED's runs/awardedToBattingTeam). Other event
 * types fingerprint by type + timestamp (no derivation reads
 * their payloads).
 */
function eventCacheFingerprint(ev: DomainEvent): string {
  const h = { a: 2166136261, b: 2166136261 ^ 0x9e3779b9 };
  h.a = mixStr(h.a, ev.type);
  h.b = mixStrB(h.b, ev.type);
  h.a = mixNum(h.a, ev.timestamp);
  h.b = mixNumB(h.b, ev.timestamp);
  if (ev.type === 'BALL_SCORED') {
    const p = ballScoredPayload(ev) as CommentaryBallPayload;
    const bi = p.ballInput ?? {};
    mixField(h, p.inningsNumber);
    mixField(h, p.overNumber);
    mixField(h, p.runsScored);
    mixField(h, p.totalRunsGained);
    mixField(h, p.score);
    mixField(h, p.wickets);
    mixField(h, p.isLegalBall);
    mixField(h, p.isWide);
    mixField(h, p.isNoBall);
    mixField(h, p.isByes);
    mixField(h, p.isLegByes);
    mixField(h, p.isWicket);
    mixField(h, p.dismissalType);
    mixField(h, p.striker);
    mixField(h, p.dismissedBatter);
    mixField(h, p.bowler);
    mixField(h, p.strikerPlayerId);
    mixField(h, p.bowlerPlayerId);
    mixField(h, p.dismissedPlayerId);
    mixField(h, p.shotZone);
    mixField(h, bi.runsScored);
    mixField(h, bi.isWide);
    mixField(h, bi.isNoBall);
    mixField(h, bi.isByes);
    mixField(h, bi.isLegByes);
    mixField(h, bi.isWicket);
    mixField(h, bi.dismissalType);
    mixField(h, bi.fielderName);
    mixField(h, bi.isStrikerOut);
    mixField(h, bi.isRetiredHurt);
    mixField(h, bi.shotZone);
  } else if (ev.type === 'PENALTY_AWARDED') {
    mixField(h, ev.payload?.runs);
    mixField(h, ev.payload?.awardedToBattingTeam);
  }
  return `${(h.a >>> 0).toString(36)}.${(h.b >>> 0).toString(36)}`;
}

/** Per-build derivation keys, computed ONCE per buildLiveSnapshot
 * call (one field-hash pass over the log): each event's own
 * fingerprint, and the rolling prefix hash before it. */
interface DerivationKeys {
  /** fingerprintBySeq[i] = eventCacheFingerprint(events[i]). */
  fingerprintBySeq: readonly string[];
  /** prefixHashBySeq[i] = hash of fingerprintBySeq[0..i-1],
   * salted with the match id. */
  prefixHashBySeq: readonly string[];
}

function derivationKeysFor(events: DomainEvent[], salt: string): DerivationKeys {
  const fingerprintBySeq = events.map(eventCacheFingerprint);
  const prefixHashBySeq = new Array<string>(events.length + 1);
  let h = { a: 2166136261, b: 2166136261 ^ 0x9e3779b9 };
  h.a = mixStr(h.a, salt);
  h.b = mixStrB(h.b, salt);
  prefixHashBySeq[0] = `${(h.a >>> 0).toString(36)}.${(h.b >>> 0).toString(36)}`;
  for (let i = 0; i < fingerprintBySeq.length; i++) {
    h.a = mixStr(h.a, fingerprintBySeq[i]);
    h.b = mixStrB(h.b, fingerprintBySeq[i]);
    prefixHashBySeq[i + 1] = `${(h.a >>> 0).toString(36)}.${(h.b >>> 0).toString(36)}`;
  }
  return { fingerprintBySeq, prefixHashBySeq };
}

const FEED_CACHE_LIMIT = 8192;

interface BallDerived {
  text: string;
  kind: LiveFeedItem['kind'];
  token: string;
}
const ballDerivedCache = new Map<string, BallDerived>();
const commentaryDerivationCache = new Map<string, FeedCommentary>();

/** Wave P (#21) test/diagnostic seam: cache hit/miss counters and
 * a full reset, so tests can prove the cache engages (and that an
 * in-place edit misses). Not used by production code. */
export const liveDerivationCacheStats = { ballHits: 0, ballMisses: 0, commentaryHits: 0, commentaryMisses: 0 };
export function clearLiveDerivationCaches(): void {
  ballDerivedCache.clear();
  commentaryDerivationCache.clear();
  liveDerivationCacheStats.ballHits = 0;
  liveDerivationCacheStats.ballMisses = 0;
  liveDerivationCacheStats.commentaryHits = 0;
  liveDerivationCacheStats.commentaryMisses = 0;
}

function cacheSet<V>(cache: Map<string, V>, key: string, value: V): void {
  if (cache.size >= FEED_CACHE_LIMIT) cache.clear();
  cache.set(key, value);
}

/** Feed text + display token for one ball event (pure per payload);
 * `fingerprint` is the event's per-build cache fingerprint. */
function cachedBallDerived(ev: DomainEvent, fingerprint: string): BallDerived {
  const key = `${ev.eventId}|${fingerprint}`;
  const hit = ballDerivedCache.get(key);
  if (hit) {
    liveDerivationCacheStats.ballHits += 1;
    return hit;
  }
  liveDerivationCacheStats.ballMisses += 1;
  const p = ballScoredPayload(ev);
  const { text, kind } = ballFeedText(p);
  const derived: BallDerived = { text, kind, token: ballToken(p) };
  cacheSet(ballDerivedCache, key, derived);
  return derived;
}

/** firestore.rules caps the snapshot's string fields (teamA/B 80,
 * venue/tournamentName 120, tossText 200, formatLabel 40,
 * statusLine/resultText 300, startedAt 40). One over-cap string
 * makes the rules reject the ENTIRE publish, so every capped field
 * is clamped where the snapshot is assembled (Live Pro bug hunt M2). */
const clampText = (value: string, max: number): string => {
  const s = value ?? '';
  return s.length > max ? s.slice(0, max) : s;
};
const clampOptText = (value: string | null, max: number): string | null =>
  value == null ? null : clampText(value, max);

/** Mirrors EventSourcedMatchEngine.maxWickets. */
function maxWicketsFor(scorecard: MatchScorecard): number {
  if (scorecard.advancedSettings?.isSuperOver) return 2;
  return Math.max(2, scorecard.advancedSettings?.players ?? 11) - 1;
}

export function oversTextFromBalls(ballsBowled: number): string {
  return `${Math.floor(ballsBowled / 6)}.${ballsBowled % 6}`;
}

function batterLine(p: InningsData['players'][number]): LiveBatterLine {
  const line: LiveBatterLine = {
    name: clampText(p.name, 80),
    runs: p.runs,
    balls: p.balls,
    fours: p.fours,
    sixes: p.sixes,
    sr: p.balls > 0 ? round2((p.runs * 100) / p.balls) : 0,
    out: !!p.isDismissed,
  };
  // Phase 1 (Player ID): carry the record's stable id when known.
  // The key is ABSENT otherwise (same Firestore undefined rule as
  // dismissalText below) so id-less records publish byte-identical
  // lines to before.
  if (p.playerId) line.playerId = clampText(p.playerId, 120);
  // 2026-11-30 live-publish fix: a not-out batter has no dismissal
  // text, and the key must be ABSENT — not `undefined`. Firestore
  // rejects any document containing an undefined value (the SDK
  // throws invalid-argument client-side), and the two not-out
  // crease batters meant EVERY live snapshot was rejected before
  // it left the phone: the scorer saw ON AIR while nothing ever
  // reached live_matches and viewers saw an empty LIVE NOW.
  const dismissalText = p.dismissalText ?? p.dismissal ?? p.dismissalInfo;
  if (dismissalText) line.dismissalText = clampText(dismissalText, 200);
  return line;
}

function bowlerLine(b: InningsData['bowlers'][number]): LiveBowlerLine {
  const line: LiveBowlerLine = {
    name: clampText(b.name, 80),
    oversText: oversTextFromBalls(b.ballsBowled),
    ballsBowled: b.ballsBowled,
    maidens: b.maidens,
    runs: b.runs,
    wickets: b.wickets,
    econ: b.ballsBowled > 0 ? round2((b.runs * 6) / b.ballsBowled) : 0,
  };
  // Phase 1 (Player ID): stable id when the record carries one
  // (absent otherwise — see batterLine).
  if (b.playerId) line.playerId = clampText(b.playerId, 120);
  return line;
}

/** Phase 2.3: commentary built for one ball of the current
 * innings, keyed in the replay result by the ball event's seq so
 * the feed merge can attach it to the item the event produced. */
interface FeedCommentary {
  en: string;
  bn: string;
  kind: CommentaryKind;
  /** The over-end summary (and, on the innings' last ball, the
   * closing line) that followed this ball — set only on the ball
   * that completed an over / closed the innings. */
  overEndEn?: string;
  overEndBn?: string;
}

/** Ball + penalty events of one innings merged into display feed
 * items, chronological (the construction `current.feed` has always
 * sliced its last-30 window from). */
function mergedFeedItems(
  views: BallEventView[],
  penalties: PenaltyEventView[],
  retiredBowlers: RetiredBowlerView[] = [],
  commentaryBySeq: Map<number, FeedCommentary> | null | undefined,
  keys: DerivationKeys,
): LiveFeedItem[] {
  // C-L6: penalty entries merge into the feed in log order so an
  // award explains the score jump it caused.
  // Live Pro bug hunt L1: sort by (ts, seq) — seq is the event's
  // position in the source log, so items sharing a millisecond
  // keep their true log order across the two merged lists instead
  // of depending on concatenation order / sort stability.
  const merged: (LiveFeedItem & { seq: number })[] = [
    ...views.map((v) => {
      const { text, kind } = cachedBallDerived(v.ev, keys.fingerprintBySeq[v.seq]);
      const item: LiveFeedItem & { seq: number } = {
        overText: clampText(v.overText, 20),
        text: clampText(text, 300),
        kind,
        ts: v.ev.timestamp,
        seq: v.seq,
      };
      // Phase 2.3: attach this ball's commentary (current innings
      // only — the map is null for every other innings). Keys are
      // set only when a text exists: no undefined values ever
      // reach the Firestore document.
      const comm = commentaryBySeq?.get(v.seq);
      if (comm) {
        item.commentaryEn = clampText(comm.en, 500);
        item.commentaryBn = clampText(comm.bn, 500);
        item.commentaryKind = comm.kind;
        if (comm.overEndEn) item.commentaryOverEndEn = clampText(comm.overEndEn, 500);
        if (comm.overEndBn) item.commentaryOverEndBn = clampText(comm.overEndBn, 500);
      }
      return item;
    }),
    ...penalties.map((pv) => ({
      overText: pv.overText,
      text: pv.awardedToBattingTeam
        ? `Penalty runs — ${pv.runs} awarded to the batting side`
        : `Penalty runs — ${pv.runs} awarded against the batting side`,
      kind: 'normal' as const,
      ts: pv.ev.timestamp,
      seq: pv.seq,
    })),
    ...retiredBowlers.map((rv) => {
      const line = bowlerRetiredHurtCommentary(rv.injured, rv.replacement);
      return {
        overText: rv.overText,
        text: clampText(line.en, 300),
        kind: 'normal' as const,
        ts: rv.ev.timestamp,
        seq: rv.seq,
        commentaryEn: clampText(line.en, 500),
        commentaryBn: clampText(line.bn, 500),
        commentaryKind: 'bowlerRetiredHurt' as const,
      };
    }),
  ];
  merged.sort((a, b) => a.ts - b.ts || a.seq - b.seq);
  return merged.map((m) => {
    const { seq: _seq, ...item } = m;
    return item;
  });
}

interface InningsDetail {
  /** Full ball-by-ball of the innings, chronological, capped at
   * the most recent 400 items (schema v2). */
  feed: LiveFeedItem[];
  overs: LiveOverSummary[];
  /** Phase 2 additions, all from the same single replay walk. */
  winPctByOver: number[] | null;
  batterOvers: LiveBatterOvers[] | null;
  keyMoments: LiveKeyMoment[] | null;
  /** Phase 4 (Wagon Wheel): per-batter shot-zone runs of the
   * innings; null when no zoned shot was recorded. */
  wagon: LiveWagonBatter[] | null;
}

function inningsDetail(
  events: DomainEvent[],
  inningsNumber: number,
  ctx: ReplayContext,
): InningsDetail {
  const views = ballEventViews(events, inningsNumber, ctx.keys);
  const penalties = penaltyEventViews(events, inningsNumber);
  const replay = replayDetail(views, penalties, ctx);
  return {
    feed: mergedFeedItems(views, penalties, retiredBowlerViews(events, inningsNumber), replay.commentaryBySeq, ctx.keys).slice(-400),
    overs: overSummaries(views, penalties),
    winPctByOver: replay.winPctByOver,
    batterOvers: replay.batterOvers
      ? replay.batterOvers.map((b) => ({ ...b, name: clampText(b.name, 80) }))
      : null,
    keyMoments: replay.keyMoments
      ? replay.keyMoments.map((k) => ({ ...k, text: clampText(k.text, 300) }))
      : null,
    wagon: (() => {
      const wagon = aggregateWagonByBatter(views.map((v) => ballScoredPayload(v.ev)));
      return wagon
        ? wagon.map((w) => ({ ...w, name: clampText(w.name, 80) }))
        : null;
    })(),
  };
}

interface ReplayContext {
  /** Batting team name (team-landmark moment text). */
  team: string;
  /** Chase target for the win% series — innings 2 only, else null. */
  target: number | null;
  totalOvers: number;
  maxWickets: number;
  /** True when the innings can have no more balls (match completed
   * or a later state superseded it), so a final partial over still
   * earns its win% point. */
  inningsConcluded: boolean;
  /** Phase 2.3: the match is a Super Over — the innings-1 win%
   * model declines it, so its series stays empty. */
  isSuperOver: boolean;
  /** Phase 2.3: build ball-by-ball commentary for this innings.
   * Only the CURRENT innings gets commentary; completed innings'
   * feeds stay exactly as they were. */
  withCommentary: boolean;
  /** Phase 2.3: append the commentary's closing innings summary
   * line (the innings is concluded). */
  commentaryInningsComplete: boolean;
  /** Wave P (#21): cache identity for this innings' commentary —
   * match id + innings number + batting team (the context's team
   * name feeds the commentary text). */
  cacheSalt: string;
  /** Wave P (#21): per-build derivation keys (per-event
   * fingerprints + rolling prefix hashes), indexed by event
   * position — a view's seq. See derivationKeysFor. */
  keys: DerivationKeys;
}

interface ReplayResult {
  winPctByOver: number[] | null;
  batterOvers: LiveBatterOvers[] | null;
  keyMoments: LiveKeyMoment[] | null;
  /** Phase 2.3: per-ball commentary keyed by ball-event seq;
   * null when commentary was not built for this innings. */
  commentaryBySeq: Map<number, FeedCommentary> | null;
}

/** Phase 2: one walk over an innings' ball events deriving the
 * per-batter runs-by-over (batsman Manhattan), the key-moments
 * timeline, and — for a chase — the win% at each completed over
 * end. Run attribution mirrors the scoring engine exactly
 * (EventSourcedMatchEngine): the striker is credited runsScored
 * unless the ball was a wide, byes or leg-byes (a no-ball's bat
 * runs count; its penalty run lives only in totalRunsGained), and
 * a ball faced is any non-wide the engine counts (legal balls and
 * no-balls). Summing a batter's runsByOver therefore equals their
 * batting-card runs — the tests pin that invariant. */
function replayDetail(
  views: BallEventView[],
  penalties: PenaltyEventView[],
  ctx: ReplayContext,
): ReplayResult {
  // Bug hunt 4 B-LOW-5 (Manhattan half): keying the per-over runs
  // by striker NAME alone merged two DISTINCT same-named batters
  // of one innings into a single Manhattan entry. Payloads carry
  // the dismissal — a dismissed batter cannot bat again in the
  // innings, so a dismissal closes its current spell and the
  // batter's next ball opens a NEW entry (duplicate display
  // names, mirroring the scorecard's two lines and
  // aggregateWagonByBatter's spell split). A retired-hurt batter
  // is the exception — not out, may resume — so a hurt retirement
  // never closes a spell. Phase 1 (Player ID): the spell keys are
  // now `strikerPlayerId ?? name` (dismissals close by
  // `dismissedPlayerId ?? name`), so two same-named batters at
  // the crease TOGETHER hold separate entries whenever the
  // payloads are stamped; unstamped payloads keep the name-only
  // behaviour (and its documented limit) exactly.
  // Bug Hunt 5 (B5-1): the fifty/hundred milestone machinery
  // lives on the SPELL too, not on the name. It was name-keyed
  // when the Manhattan split landed, so two same-named batters
  // shared one cumulative counter — 30 + 20 announced a fifty
  // neither man scored, and a genuine second fifty was
  // suppressed (or converted into a false hundred) because the
  // name was already flagged. Each spell now carries its own
  // cumulative runs/balls and milestone flags; a new spell
  // starts fresh, a retired-hurt resumption continues its spell
  // (and its count), exactly as the per-over runs behave.
  interface BatterSpell {
    name: string;
    /** The spell's identity key (`strikerPlayerId ?? name`) — the
     * Phase 2.3 commentary walk uses it to find the crease partner
     * (the other still-open spell) for over-end summaries. */
    key: string;
    /** Phase 1: the spell-opening payload's strikerPlayerId stamp,
     * when it carried one. */
    playerId?: string;
    byOver: Map<number, number>;
    cumRuns: number;
    cumBalls: number;
    fiftyDone: boolean;
    hundredDone: boolean;
  }
  const batterSpells: BatterSpell[] = [];
  const currentSpellByKey = new Map<string, BatterSpell>();
  const dismissedKeys = new Set<string>();
  const bowlerWickets = new Map<string, number>();
  const moments: LiveKeyMoment[] = [];
  const winSeries: number[] = [];
  // Phase 2.3: per-ball commentary contexts, parallel to `views`,
  // recorded during this same walk (the spell machinery already
  // tracks the striker's runs/balls). Only recorded when the
  // caller wants commentary (the current innings).
  const commContexts: CommentaryBallContext[] = [];

  let teamRuns = 0;
  let teamWickets = 0;
  let legalBalls = 0;
  let maxOver = 0;
  let team100Done = false;
  let team200Done = false;

  const checkTeamLandmarks = (overText: string) => {
    if (!team100Done && teamRuns >= 100) {
      team100Done = true;
      moments.push({ overText, kind: 'team100', text: `${ctx.team} pass 100` });
    }
    if (!team200Done && teamRuns >= 200) {
      team200Done = true;
      moments.push({ overText, kind: 'team200', text: `${ctx.team} pass 200` });
    }
  };

  // Batting-side penalty awards enter the running total at the
  // moment they occur in the log — NOT at over end. Bug Hunt 6
  // BH6-55: folding them in only inside endOver left every
  // mid-over commentary context (and any landmark the award
  // itself crossed) reading the pre-award score: 3 singles, a
  // +5 penalty and a wicket read "3/1" on the wicket ball when
  // the scoreboard already said 8/1. Penalties and balls share
  // one log, so the walk applies each award just before the
  // first ball that follows it (overSummaries reconciles the
  // innings total the same way, per over).
  const pendingPens = penalties
    .filter((pv) => pv.awardedToBattingTeam)
    .sort((a, b) => a.seq - b.seq);
  let penIdx = 0;
  const applyPenaltiesUpTo = (seq: number): void => {
    while (penIdx < pendingPens.length && pendingPens[penIdx].seq < seq) {
      const pv = pendingPens[penIdx++];
      teamRuns += pv.runs;
      checkTeamLandmarks(pv.overText);
    }
  };

  let curOver = 0;
  let legalInCurOver = 0;
  const endOver = () => {
    // Bug Hunt 5 (B5-3): in a >50-over innings every live
    // estimate is null (the predictor declines beyond 300
    // balls) but the TERMINAL state still returns an exact
    // value — pushing it alone left a one-point series ([98])
    // that the viewer plots at over 1, a degenerate "worm" for
    // a completed 60-over chase. The series is index-aligned
    // with overs, so when the allocation exceeds the resource
    // table it must stay EMPTY, terminal point included; the
    // header winPct still carries the exact terminal value.
    if (ctx.totalOvers * 6 <= 300) {
      if (ctx.target != null) {
        const pct = predictChaseWinPct({
          runsNeeded: ctx.target - teamRuns,
          ballsLeft: ctx.totalOvers * 6 - legalBalls,
          ballsBowled: legalBalls,
          wicketsLeft: Math.max(0, ctx.maxWickets - teamWickets),
          totalOvers: ctx.totalOvers,
          // Phase 3: the resource model anchors on the target and
          // the true wickets lost (ctx.target is non-null here).
          target: ctx.target,
          wicketsLost: teamWickets,
          maxWickets: ctx.maxWickets,
        });
        if (pct != null) winSeries.push(pct);
      } else {
        // Phase 2.3: innings 1 — the innings-1 model's value at
        // this over end. Same perspective as the chase series
        // (the BATTING team's win share on the same 2..98 scale),
        // and at the innings' final over end the model's
        // completed branch yields the defending share the chase
        // model opens innings 2 with — the two series meet at
        // the break by construction. The model itself declines
        // Super Overs and >50-over matches (null → no point).
        const pct = predictInnings1WinPct({
          runs: teamRuns,
          wicketsLost: teamWickets,
          ballsBowled: legalBalls,
          totalOvers: ctx.totalOvers,
          isSuperOver: ctx.isSuperOver,
          // BH6-32: the match's real wickets limit, so an
          // 8-a-side innings is "completed" at 7 down here too.
          maxWickets: ctx.maxWickets,
        });
        if (pct != null) winSeries.push(pct);
      }
    }
  };

  for (const v of views) {
    const p = ballScoredPayload(v.ev);
    const over = p.overNumber ?? 1;
    // BH6-55: awards logged before this ball count toward it —
    // applied BEFORE the over-change endOver() so an award
    // logged at an over boundary lands in the completed over's
    // end state, exactly as the scoreboard books it.
    applyPenaltiesUpTo(v.seq);
    if (curOver === 0) {
      curOver = over;
    } else if (over !== curOver) {
      endOver();
      curOver = over;
      legalInCurOver = 0;
    }
    if (over > maxOver) maxOver = over;

    teamRuns += p.totalRunsGained ?? p.runsScored ?? 0;
    if (p.isLegalBall) {
      legalBalls += 1;
      legalInCurOver += 1;
    }

    const striker = p.striker;
    if (striker) {
      const faced = (p.isLegalBall || p.isNoBall) && !p.isWide;
      const credited = !p.isWide && !p.isByes && !p.isLegByes ? (p.runsScored ?? 0) : 0;
      const dismissedHere = p.isWicket && (p.dismissedBatter ?? striker) === striker;
      if (faced || credited > 0 || dismissedHere) {
        // Phase 1: key the spell by the payload's stable stamp
        // when present, the striker name otherwise.
        const spellKey = p.strikerPlayerId ?? striker;
        let spell = currentSpellByKey.get(spellKey);
        if (!spell || dismissedKeys.has(spellKey)) {
          spell = {
            name: striker,
            key: spellKey,
            byOver: new Map(),
            cumRuns: 0,
            cumBalls: 0,
            fiftyDone: false,
            hundredDone: false,
          };
          if (p.strikerPlayerId) spell.playerId = p.strikerPlayerId;
          batterSpells.push(spell);
          currentSpellByKey.set(spellKey, spell);
          dismissedKeys.delete(spellKey);
        }
        if (credited > 0) spell.byOver.set(over, (spell.byOver.get(over) ?? 0) + credited);
        if (faced) spell.cumBalls += 1;
        const prev = spell.cumRuns;
        const next = prev + credited;
        spell.cumRuns = next;
        if (!spell.hundredDone && prev < 100 && next >= 100) {
          spell.hundredDone = true;
          spell.fiftyDone = true;
          moments.push({
            overText: v.overText,
            kind: 'hundred',
            text: `${striker} reaches 100 (${spell.cumBalls}b)`,
          });
        } else if (!spell.fiftyDone && prev < 50 && next >= 50) {
          spell.fiftyDone = true;
          moments.push({
            overText: v.overText,
            kind: 'fifty',
            text: `${striker} reaches 50 (${spell.cumBalls}b)`,
          });
        }
      }
    }

    if (p.isWicket) {
      teamWickets += 1;
      moments.push({ overText: v.overText, kind: 'wicket', text: cachedBallDerived(v.ev, ctx.keys.fingerprintBySeq[v.seq]).text });
      // Bug Hunt 4 (HIGH): the five-fer count must credit the
      // bowler exactly as the scoring engine's bowling card does —
      // only bowler-credited dismissals (Bowled/Caught/LBW/Stumped/
      // Hit Wicket). Run Out, Retired Out, Obstructing the Field,
      // Timed Out and Hit the Ball Twice are team wickets; counting
      // them here announced "Five wickets" for a bowler the card
      // credited with four. isBowlerCredited is the engine's own
      // source of truth and, like the engine's
      // `!dismissalType || isBowlerCredited(...)`, treats a missing
      // dismissalType (legacy events) as credited.
      if (p.bowler && isBowlerCredited(p.dismissalType as DismissalType | undefined)) {
        // Phase 1: two same-named bowlers count their five-fer
        // race separately when the payloads carry the stamp.
        const bowlerKey = p.bowlerPlayerId ?? p.bowler;
        const n = (bowlerWickets.get(bowlerKey) ?? 0) + 1;
        bowlerWickets.set(bowlerKey, n);
        if (n === 5) {
          moments.push({
            overText: v.overText,
            kind: 'fivefer',
            text: `Five wickets for ${p.bowler}`,
          });
        }
      }
      // Bug hunt 4 B-LOW-5: close the dismissed batter's
      // Manhattan spell (see the batterSpells note above). For a
      // non-striker run out this names the non-striker, so the
      // striker's own spell is untouched; a hurt retirement never
      // closes a spell. Phase 1: the closed key is the payload's
      // dismissedPlayerId stamp when present, so a stamped
      // non-striker dismissal never closes the striker's spell
      // even when the two share a name.
      const dismissalType = p.dismissalType ?? '';
      if (dismissalType !== 'Retired Hurt' && dismissalType !== 'Retire Hurt') {
        const dismissed = p.dismissedBatter ?? striker;
        if (dismissed) dismissedKeys.add(p.dismissedPlayerId ?? dismissed);
      }
    }

    checkTeamLandmarks(v.overText);

    if (ctx.withCommentary) {
      // Phase 2.3: record the after-ball context buildCommentary
      // will ask for. The striker's figures are his spell's
      // counters; the crease partner is the most recently opened
      // still-open spell that is not the striker's (a retired-hurt
      // batter's spell is always older than his replacement's, so
      // the latest open spell is the true partner while he is off
      // the field). The broadcast ball part is read back from the
      // view's own overText — ballEventViews already applied the
      // extras rule (C-L1) when it stamped it.
      const strikerKey = p.striker ? (p.strikerPlayerId ?? p.striker) : null;
      const strikerSpell = strikerKey ? currentSpellByKey.get(strikerKey) : undefined;
      let partner: BatterSpell | undefined;
      for (let i = batterSpells.length - 1; i >= 0; i--) {
        const s = batterSpells[i];
        if (s.key === strikerKey || dismissedKeys.has(s.key)) continue;
        partner = s;
        break;
      }
      const ballPart = Number(v.overText.split('.')[1]);
      const bowlerKey = p.bowler ? (p.bowlerPlayerId ?? p.bowler) : null;
      commContexts.push({
        teamRuns,
        teamWickets,
        strikerRuns: strikerSpell?.cumRuns ?? 0,
        strikerBalls: strikerSpell?.cumBalls ?? 0,
        overNumber: over,
        ballInOver: Number.isFinite(ballPart) ? ballPart : 1,
        isLastBallOfOver: legalInCurOver === 6,
        ...(partner
          ? {
              nonStrikerName: partner.name,
              nonStrikerRuns: partner.cumRuns,
              nonStrikerBalls: partner.cumBalls,
            }
          : {}),
        ...(bowlerKey ? { bowlerWickets: bowlerWickets.get(bowlerKey) ?? 0 } : {}),
        teamName: ctx.team,
      });
    }
  }

  // Awards logged after the innings' last ball still count
  // toward its final state (BH6-55).
  applyPenaltiesUpTo(Number.POSITIVE_INFINITY);

  // The last over earns its win% point when it completed, or when
  // the innings itself is over (target reached / all out mid-over:
  // the predictor maps runsNeeded <= 0 to 98 and returns null when
  // nothing is left, so a dead state simply adds no point).
  if (curOver > 0 && (legalInCurOver === 6 || ctx.inningsConcluded)) endOver();

  // Phase 2.3: turn the recorded contexts into commentary entries
  // and align them with the ball events. buildCommentary emits
  // exactly one non-overEnd entry per payload, in order; overEnd
  // entries (over summaries, and the closing line when the
  // innings is complete) attach to the ball they followed.
  //
  // Wave P (#21): the derivation now runs PER BALL through the
  // session cache. A ball's commentary is a pure function of
  // (payload, after-ball context) — buildCommentary consults no
  // cross-ball state except the closing line, which depends on
  // the LAST ball + the innings-complete flag — so building one
  // ball at a time yields exactly the batch output: the ball's
  // own line, then its overEnd entries in order (the over summary,
  // and for the last ball the closing line when the innings is
  // complete), space-joined onto overEndEn/overEndBn exactly as
  // the old merge loop did. The cache key (eventId + payload
  // fingerprint + prefix hash + last-ball tail flag) is defined
  // at the top of this module.
  let commentaryBySeq: Map<number, FeedCommentary> | null = null;
  if (ctx.withCommentary) {
    commentaryBySeq = new Map();
    for (let vi = 0; vi < views.length; vi++) {
      const v = views[vi];
      const isLast = vi === views.length - 1;
      const key =
        `${ctx.cacheSalt}|${v.ev.eventId}|${ctx.keys.fingerprintBySeq[v.seq]}|${ctx.keys.prefixHashBySeq[v.seq] ?? ''}` +
        (isLast ? `|tail:${ctx.commentaryInningsComplete ? 1 : 0}` : '');
      let fc = commentaryDerivationCache.get(key);
      if (fc) {
        liveDerivationCacheStats.commentaryHits += 1;
      } else {
        liveDerivationCacheStats.commentaryMisses += 1;
        const entries = buildCommentary([ballScoredPayload(v.ev)], () => commContexts[vi], {
          inningsComplete: isLast && ctx.commentaryInningsComplete,
        });
        const head = entries[0];
        fc = { en: head.en, bn: head.bn, kind: head.kind };
        for (const entry of entries.slice(1)) {
          if (entry.kind !== 'overEnd') continue;
          fc.overEndEn = fc.overEndEn ? `${fc.overEndEn} ${entry.en}` : entry.en;
          fc.overEndBn = fc.overEndBn ? `${fc.overEndBn} ${entry.bn}` : entry.bn;
        }
        cacheSet(commentaryDerivationCache, key, fc);
      }
      commentaryBySeq.set(v.seq, fc);
    }
  }

  return {
    winPctByOver: winSeries.length > 0 ? winSeries : null,
    batterOvers:
      batterSpells.length === 0
        ? null
        : batterSpells.map((spell) => {
            const line: LiveBatterOvers = {
              name: spell.name,
              runsByOver: Array.from({ length: maxOver }, (_, i) => spell.byOver.get(i + 1) ?? 0),
            };
            if (spell.playerId) line.playerId = spell.playerId;
            return line;
          }),
    keyMoments: moments.length > 0 ? moments : null,
    commentaryBySeq,
  };
}

function inningsSummary(
  inn: InningsData,
  events: DomainEvent[],
  isCurrentInnings: boolean,
  matchCompleted: boolean,
  chase: { target: number | null; totalOvers: number; maxWickets: number; isSuperOver: boolean },
  cacheSalt: string,
  keys: DerivationKeys,
): LiveInningsSummary {
  // Bug hunt 2026-11-26 C-L3: the old hand-rolled predicate dropped a
  // not-out batter who had faced only wides once the match completed
  // (the crease-pair clause was disabled by `!completed`). The domain
  // batting card already classifies this correctly — reuse it.
  // Live Pro bug hunt L5: legacy/imported innings states can omit
  // whole arrays (fallOfWickets, pastPartnerships, players,
  // bowlers). The builder must degrade to empty lists, never throw
  // — a throw here silently kills every publish of the match.
  const safeInn: InningsData = inn.players ? inn : { ...inn, players: [] };
  const batting = getBattedPlayers(safeInn).map(batterLine);
  // C-L2: a bowler whose only deliveries are wides still belongs on
  // the card (runs conceded, possibly a stumping wicket).
  const bowling = (inn.bowlers ?? [])
    .filter((b) => b.ballsBowled > 0 || b.wickets > 0 || b.runs > 0)
    .map(bowlerLine);
  const detail = inningsDetail(events, inn.inningsNumber, {
    team: inn.team,
    target: inn.inningsNumber === 2 ? chase.target : null,
    totalOvers: chase.totalOvers,
    maxWickets: chase.maxWickets,
    inningsConcluded: matchCompleted || !isCurrentInnings,
    isSuperOver: chase.isSuperOver,
    // Phase 2.3: commentary is built for the current innings only
    // (completed innings' feeds stay byte-identical to before);
    // its closing line is earned when this innings can have no
    // more balls — match over, allocation bowled out, or all out.
    withCommentary: isCurrentInnings,
    commentaryInningsComplete:
      isCurrentInnings &&
      (matchCompleted || inn.totalBalls >= chase.totalOvers * 6 || inn.totalWickets >= chase.maxWickets),
    cacheSalt,
    keys,
  });
  // Schema v2 partnerships: completed stands are never active; the
  // current partnership is appended (active) only for the innings
  // actually in progress, and only once both batters are named.
  // Phase 1: the domain Partnership's stable batter ids ride along
  // when present (keys absent otherwise).
  const partnershipLine = (
    p: { batter1?: string; batter2?: string; batter1Id?: string; batter2Id?: string; runs: number; balls: number },
    active: boolean,
  ) => {
    const line: LiveInningsSummary['partnerships'][number] = {
      batter1: clampText(p.batter1 ?? '', 80),
      batter2: clampText(p.batter2 ?? '', 80),
      runs: p.runs,
      balls: p.balls,
      active,
    };
    if (p.batter1Id) line.batter1Id = clampText(p.batter1Id, 120);
    if (p.batter2Id) line.batter2Id = clampText(p.batter2Id, 120);
    return line;
  };
  const partnerships = (inn.pastPartnerships ?? []).map((p) => partnershipLine(p, false));
  const cp = inn.currentPartnership;
  if (
    isCurrentInnings &&
    !matchCompleted &&
    cp &&
    (cp.batter1 ?? '').trim() !== '' &&
    (cp.batter2 ?? '').trim() !== ''
  ) {
    partnerships.push(partnershipLine(cp, true));
  }
  return {
    inningsNumber: inn.inningsNumber,
    team: clampText(inn.team, 80),
    bowlingTeam: clampText(inn.bowlingTeam, 80),
    runs: inn.totalRuns,
    wickets: inn.totalWickets,
    oversText: inn.oversString,
    ballsBowled: inn.totalBalls,
    batting,
    bowling,
    extras: {
      total:
        (inn.wideRuns ?? 0) +
        (inn.nbRuns ?? 0) +
        (inn.byeRuns ?? 0) +
        (inn.lbRuns ?? 0) +
        (inn.penaltyRuns ?? 0),
      wides: inn.wideRuns ?? 0,
      noBalls: inn.nbRuns ?? 0,
      byes: inn.byeRuns ?? 0,
      legByes: inn.lbRuns ?? 0,
      penalties: inn.penaltyRuns ?? 0,
    },
    // Phase 1 (Player ID): the snapshot FoW playerId is the
    // dismissed batter's STABLE id. The domain FallOfWicket.playerId
    // is POSITIONAL (the batter's Player.id at the time) and must
    // never be copied here — resolve through the innings Player
    // records instead: match by positional id first, else by
    // (cleaned) name, and take that record's stable playerId.
    fallOfWickets: (inn.fallOfWickets ?? []).map((f) => {
      const line: LiveInningsSummary['fallOfWickets'][number] = {
        score: f.score,
        wicket: f.wicket,
        overText: clampText(f.over, 20),
        player: clampText(f.player, 80),
      };
      const record =
        (f.playerId
          ? safeInn.players.find((pl) => pl.id === f.playerId)
          : undefined) ??
        safeInn.players.find(
          (pl) =>
            playerNameKey(pl.name) ===
            playerNameKey(f.player ?? ''),
        );
      if (record?.playerId) line.playerId = clampText(record.playerId, 120);
      return line;
    }),
    partnerships,
    yetToBat: getDidNotBatNames(safeInn).slice(0, 30).map((n) => clampText(n, 80)),
    feed: detail.feed,
    overs: detail.overs,
    winPctByOver: detail.winPctByOver,
    batterOvers: detail.batterOvers,
    keyMoments: detail.keyMoments,
    wagon: detail.wagon,
  };
}

interface BallEventView {
  ev: DomainEvent;
  /** Position of the event in the source log (feed ordering, L1). */
  seq: number;
  overText: string;
  token: string;
}

interface PenaltyEventView {
  ev: DomainEvent;
  /** Position of the event in the source log (feed ordering, L1). */
  seq: number;
  overText: string;
  /** Over (1-based) the award lands in — the over in progress. */
  over: number;
  runs: number;
  awardedToBattingTeam: boolean;
}

/** Where innings 2 begins in the log (for attributing PENALTY_AWARDED
 * events, whose payloads carry no innings number). */
function secondInningsStartIndex(events: DomainEvent[]): number {
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.type === 'INNINGS_STARTED' && (ev.payload?.inningsNumber ?? 1) === 2) return i;
    if (isBallScored(ev) && (ballScoredPayload(ev).inningsNumber ?? 1) === 2) return i;
  }
  return Number.POSITIVE_INFINITY;
}

/** Walks one innings' BALL_SCORED events once, deriving broadcast over
 * notation (legal-ball counting) and display tokens. */
function ballEventViews(events: DomainEvent[], inningsNumber: number, keys: DerivationKeys): BallEventView[] {
  const views: BallEventView[] = [];
  const legalInOver = new Map<number, number>();
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!isBallScored(ev)) continue;
    const p = ballScoredPayload(ev);
    if ((p.inningsNumber ?? 1) !== inningsNumber) continue;
    const over = p.overNumber ?? 1;
    const before = legalInOver.get(over) ?? 0;
    const after = before + (p.isLegalBall ? 1 : 0);
    legalInOver.set(over, after);
    // Bug hunt 2026-11-26 C-L1: an extra is broadcast against the
    // NEXT legal ball's number (two wides opening an over are both
    // "0.1", not a duplicated "0.0").
    const ballPart = p.isLegalBall ? after : Math.min(6, after + 1);
    views.push({ ev, seq: i, overText: `${over - 1}.${ballPart}`, token: cachedBallDerived(ev, keys.fingerprintBySeq[i]).token });
  }
  return views;
}

/** Bug hunt 2026-11-26 C-L6: penalty awards are PENALTY_AWARDED events,
 * not balls — the old builder ignored them, so the Overs tab never
 * reconciled with the innings total and the feed showed an
 * unexplained jump. Attribute each award to the over in progress at
 * its position in the log (the engine does the same via thisOverLog). */
interface RetiredBowlerView {
  ev: DomainEvent;
  seq: number;
  overText: string;
  injured: string;
  replacement: string;
}

/** Bowler retired-hurt changes (2026-12-21) as feed entries, in
 * log order like penalties. */
function retiredBowlerViews(events: DomainEvent[], inningsNumber: number): RetiredBowlerView[] {
  const views: RetiredBowlerView[] = [];
  const split = secondInningsStartIndex(events);
  let legalSoFar = 0;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const segment = i < split ? 1 : 2;
    if (isBallScored(ev)) {
      const p = ballScoredPayload(ev);
      if ((p.inningsNumber ?? 1) === inningsNumber && p.isLegalBall) legalSoFar += 1;
      continue;
    }
    if (ev.type !== 'BOWLER_CHANGED' || segment !== inningsNumber) continue;
    if (ev.payload?.reason !== 'retired-hurt') continue;
    const over = legalSoFar === 0 ? 1 : Math.floor((legalSoFar - 1) / 6) + 1;
    const ballPart = legalSoFar === 0 ? 0 : ((legalSoFar - 1) % 6) + 1;
    views.push({
      ev,
      seq: i,
      overText: `${over - 1}.${ballPart}`,
      injured: String(ev.payload?.previousBowlerName ?? ''),
      replacement: String(ev.payload?.bowlerName ?? ''),
    });
  }
  return views;
}

function penaltyEventViews(events: DomainEvent[], inningsNumber: number): PenaltyEventView[] {
  const views: PenaltyEventView[] = [];
  const split = secondInningsStartIndex(events);
  let legalSoFar = 0;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const segment = i < split ? 1 : 2;
    if (isBallScored(ev)) {
      const p = ballScoredPayload(ev);
      if ((p.inningsNumber ?? 1) === inningsNumber && p.isLegalBall) legalSoFar += 1;
      continue;
    }
    if (ev.type !== 'PENALTY_AWARDED' || segment !== inningsNumber) continue;
    const runs = typeof ev.payload?.runs === 'number' ? ev.payload.runs : 0;
    // An award logged exactly at an over boundary belongs to the
    // over just completed (the incident happened in it; the scorer
    // confirms the award after the ball) — grouping it into the
    // next over would invent a phantom over row with runs but no
    // balls.
    const over = legalSoFar === 0 ? 1 : Math.floor((legalSoFar - 1) / 6) + 1;
    // Bug hunt 3 C3-5: at an exact over boundary legalSoFar % 6 is 0,
    // which stamped the award "0.0" / "1.0" — duplicating the
    // innings-start label. The feed's own notation for the last ball
    // of the completed over is ".6", so the ball part is the position
    // of the most recent legal ball within its over.
    const ballPart = legalSoFar === 0 ? 0 : ((legalSoFar - 1) % 6) + 1;
    views.push({
      ev,
      seq: i,
      overText: `${over - 1}.${ballPart}`,
      over,
      runs,
      awardedToBattingTeam: ev.payload?.awardedToBattingTeam !== false,
    });
  }
  return views;
}

function overSummaries(views: BallEventView[], penalties: PenaltyEventView[]): LiveOverSummary[] {
  const byOver = new Map<number, LiveOverSummary>();
  const rowFor = (over: number): LiveOverSummary => {
    let row = byOver.get(over);
    if (!row) {
      row = { over, runs: 0, wickets: 0, balls: [], bowler: null };
      byOver.set(over, row);
    }
    return row;
  };
  for (const v of views) {
    const p = ballScoredPayload(v.ev);
    const row = rowFor(p.overNumber ?? 1);
    row.runs += p.totalRunsGained ?? p.runsScored ?? 0;
    if (p.isWicket) row.wickets += 1;
    row.balls.push(v.token);
    // The Overs tab names who bowled each over: stamp the bowler of
    // the over's FIRST ball event (views arrive in log order). A
    // mid-over bowler change keeps the first name — the row names
    // the over's bowler, not every spell within it. A row created
    // only by a penalty award never passes through here, so its
    // bowler stays null (never undefined — Firestore-safe).
    if (row.bowler === null && p.bowler) row.bowler = clampText(p.bowler, 80);
  }
  // C-L6: penalties AGAINST the batting side never touch this
  // innings' total (they credit the other innings), so only
  // batting-side awards reconcile the over with the total.
  for (const pv of penalties) {
    if (pv.awardedToBattingTeam) rowFor(pv.over).runs += pv.runs;
  }
  return [...byOver.values()].sort((a, b) => a.over - b.over);
}

export interface BuildLiveSnapshotOptions {
  tournamentName?: string | null;
  /** Schema v2: tournament points table computed at the publish
   * call site (standings need the local archive, which the pure
   * builder must not reach into). Null for non-tournament matches
   * and whenever the call site could not compute it. */
  pointsTable?: LivePointsTableRow[] | null;
}

/** Both squads' names for the viewer's Info tab; null when either
 * squad is missing or empty (an XI list with a hole in it would
 * mislead more than its absence). */
function buildSquads(scorecard: MatchScorecard): LiveSquads | null {
  const teamA = teamPlayerNames(scorecard.teamASquad ?? []);
  const teamB = teamPlayerNames(scorecard.teamBSquad ?? []);
  if (teamA.length === 0 || teamB.length === 0) return null;
  return {
    teamA: teamA.slice(0, 30).map((n) => clampText(n, 80)),
    teamB: teamB.slice(0, 30).map((n) => clampText(n, 80)),
  };
}

export function buildLiveSnapshot(
  scorecard: MatchScorecard,
  events: DomainEvent[],
  options: BuildLiveSnapshotOptions = {},
): LiveMatchSnapshot {
  // Bug hunt 2026-11-26 C-M1: ABANDONED is terminal too — a match
  // concluded below the DLS minimum overs used to be published as
  // 'live' with a chase status line until the 6h age-out.
  const completed = scorecard.status === 'COMPLETED' || scorecard.status === 'ABANDONED';
  const inningsList: InningsData[] = [];
  if (scorecard.firstInnings) inningsList.push(scorecard.firstInnings);
  if (scorecard.secondInnings) inningsList.push(scorecard.secondInnings);

  const currentInn =
    scorecard.currentInnings === 2 && scorecard.secondInnings
      ? scorecard.secondInnings
      : scorecard.firstInnings ?? null;

  // Phase 2: the chase target is needed while building the
  // innings summaries (the win%-by-over replay), not only in the
  // current-state block below — computed once here with the same
  // formula that block has always used, and reused there.
  const chaseTarget =
    currentInn && currentInn.inningsNumber === 2
      ? scorecard.targetScore > 0
        ? scorecard.targetScore
        : scorecard.firstInnings
          ? scorecard.firstInnings.totalRuns + 1
          : null
      : null;

  // Wave P (#21): per-build derivation keys over the whole log,
  // computed once — the feed/commentary caches key each ball by
  // its own fingerprint and the hash of everything before it
  // (see the cache note at the top of this module).
  const keys = derivationKeysFor(events, scorecard.id);
  const innings: LiveInningsSummary[] = inningsList.map((inn) =>
    inningsSummary(inn, events, inn === currentInn, completed, {
      target: chaseTarget,
      totalOvers: scorecard.totalOvers,
      maxWickets: maxWicketsFor(scorecard),
      isSuperOver: scorecard.advancedSettings?.isSuperOver === true,
    }, `${scorecard.id}|${inn.inningsNumber}|${inn.team}`, keys),
  );
  const currentSummary = currentInn
    ? innings.find((s) => s.inningsNumber === currentInn.inningsNumber)
    : undefined;

  let current: LiveCurrentState | null = null;
  let statusLine = `${scorecard.teamA} vs ${scorecard.teamB}`;

  if (currentInn) {
    const isChase = currentInn.inningsNumber === 2;
    // Hoisted above (Phase 2) — identical formula, single source.
    const target = chaseTarget;
    const totalBallsInMatch = scorecard.totalOvers * 6;
    const ballsLeft = isChase ? Math.max(0, totalBallsInMatch - currentInn.totalBalls) : null;
    // Bug hunt 2026-11-26 C-M2: never publish negative chase figures
    // (a winning boundary used to produce "REQ -4.00" until the
    // completion publish landed).
    const runsNeeded = target != null ? Math.max(0, target - currentInn.totalRuns) : null;
    const crr = currentInn.totalBalls > 0 ? round2((currentInn.totalRuns * 6) / currentInn.totalBalls) : 0;
    const reqRate =
      runsNeeded != null && runsNeeded > 0 && ballsLeft != null && ballsLeft > 0
        ? round2((runsNeeded * 6) / ballsLeft)
        : null;

    const curPlayers = currentInn.players ?? [];
    const curBowlers = currentInn.bowlers ?? [];
    const strikerP = curPlayers[currentInn.strikerIdx];
    const nonStrikerP = curPlayers[currentInn.nonStrikerIdx];
    const bowlerB = curBowlers[currentInn.currentBowlerIdx];

    // Schema v2: the per-innings detail (full feed + overs) is
    // computed once in the innings summary; `current` keeps its
    // original windows over the same data — the last-30 feed slice
    // (newest first) and the summary's over rows.
    const feed: LiveFeedItem[] = currentSummary ? currentSummary.feed.slice(-30).reverse() : [];
    const recentBalls: string[] = currentSummary
      ? currentSummary.overs.flatMap((o) => o.balls).slice(-10)
      : [];

    // Win probability of the batting side. Innings 2 uses the
    // chase model (unchanged); Phase 2.3 gives innings 1 the
    // innings-1 model, whose completed branch hands over to the
    // chase model's opening value at the break. Both stay null
    // once the match is completed, and the innings-1 model itself
    // declines Super Overs and >50-over matches.
    let winPct: number | null = null;
    if (!completed) {
      if (isChase && runsNeeded != null && ballsLeft != null) {
        winPct = predictChaseWinPct({
          runsNeeded,
          ballsLeft,
          ballsBowled: currentInn.totalBalls,
          // Bug hunt 2026-11-26 C-M3: wickets in hand come from
          // the match's real limit (players per side - 1, or 2
          // for a Super Over) — not a hard-coded 10.
          wicketsLeft: Math.max(0, maxWicketsFor(scorecard) - currentInn.totalWickets),
          totalOvers: scorecard.totalOvers,
          // Phase 3: resource-model anchor + true wickets lost.
          target: target ?? undefined,
          wicketsLost: currentInn.totalWickets,
          maxWickets: maxWicketsFor(scorecard),
        });
      } else if (currentInn.inningsNumber === 1) {
        winPct = predictInnings1WinPct({
          runs: currentInn.totalRuns,
          wicketsLost: currentInn.totalWickets,
          ballsBowled: currentInn.totalBalls,
          totalOvers: scorecard.totalOvers,
          isSuperOver: scorecard.advancedSettings?.isSuperOver === true,
          // BH6-32: the match's real wickets limit (see the
          // chase branch's C-M3 note above).
          maxWickets: maxWicketsFor(scorecard),
        });
      }
    }

    current = {
      battingTeam: clampText(currentInn.team, 80),
      bowlingTeam: clampText(currentInn.bowlingTeam, 80),
      runs: currentInn.totalRuns,
      wickets: currentInn.totalWickets,
      oversText: currentInn.oversString,
      ballsBowled: currentInn.totalBalls,
      target,
      crr,
      reqRate,
      runsNeeded,
      ballsLeft,
      striker: strikerP ? batterLine(strikerP) : null,
      nonStriker: nonStrikerP ? batterLine(nonStrikerP) : null,
      // Live Pro bug hunt L6: a bowler selected but yet to bowl a
      // ball is not "the bowler" yet — publish null, not a 0-ball
      // line (>= 0 was always true).
      bowler: bowlerB && bowlerB.ballsBowled > 0 ? bowlerLine(bowlerB) : null,
      recentBalls,
      feed,
      overs: currentSummary ? currentSummary.overs : [],
      winPct,
    };

    // Phase 1 (Player ID): top-level crease ids for the viewer.
    // Keys stay ABSENT when the innings records carry no stable id
    // (the same Firestore undefined discipline as batterLine), so
    // id-less matches publish a byte-identical `current` block.
    // bowlerPlayerId follows the published bowler line: it is only
    // set when that line exists (bowler selected AND has bowled).
    // Phase 3.2 (Umpire view): the innings length, so the umpire
    // page can compute innings-1 balls remaining viewer-side (the
    // chase branch already publishes ballsLeft). Same absence
    // discipline as the ids below: the key stays ABSENT when the
    // scorecard has no sane allocation — never an undefined value
    // (Firestore rejects those and the publish would fail whole).
    if (Number.isFinite(scorecard.totalOvers) && scorecard.totalOvers > 0) {
      current.totalOvers = scorecard.totalOvers;
    }

    if (strikerP?.playerId) current.strikerPlayerId = strikerP.playerId;
    if (nonStrikerP?.playerId) current.nonStrikerPlayerId = nonStrikerP.playerId;
    if (bowlerB && bowlerB.ballsBowled > 0 && bowlerB.playerId) {
      current.bowlerPlayerId = bowlerB.playerId;
    }

    if (completed) {
      statusLine =
        scorecard.result ??
        (scorecard.status === 'ABANDONED' ? 'Match abandoned' : 'Match completed');
    } else if (isChase && runsNeeded != null && ballsLeft != null) {
      statusLine =
        runsNeeded > 0
          ? `${currentInn.team} need ${runsNeeded} off ${ballsLeft} balls`
          : `${currentInn.team} won the chase`;
    } else {
      statusLine = `${currentInn.team} ${currentInn.totalRuns}/${currentInn.totalWickets} (${currentInn.oversString} ov) · CRR ${crr.toFixed(2)}`;
    }
  }

  if (completed && scorecard.result) statusLine = scorecard.result;

  const formatLabel =
    scorecard.totalOvers === 20
      ? 'T20'
      : scorecard.totalOvers === 10
        ? 'T10'
        : scorecard.totalOvers === 50
          ? 'ODI · 50 overs'
          : `${scorecard.totalOvers} overs`;

  return {
    schemaVersion: 2,
    matchId: clampText(scorecard.id, 120),
    status: completed ? 'completed' : 'live',
    teamA: clampText(scorecard.teamA, 80),
    teamB: clampText(scorecard.teamB, 80),
    tournamentName: clampOptText(options.tournamentName ?? null, 120),
    squads: buildSquads(scorecard),
    // Live Pro bug hunt M1: firestore.rules caps pointsTable at 20
    // rows — a larger table would make the rules reject EVERY
    // publish of this match, so cap here at the builder.
    pointsTable: options.pointsTable
      ? options.pointsTable
          .slice(0, 20)
          .map((r) => ({ ...r, team: clampText(r.team, 80) }))
      : null,
    venue: clampOptText(scorecard.venue ?? null, 120),
    formatLabel: clampText(formatLabel, 40),
    tossText: clampOptText(
      scorecard.tossWinner
        ? `${scorecard.tossWinner} won the toss & elected to ${scorecard.tossDecision === 'Batting' ? 'bat' : 'bowl'}`
        : null,
      200,
    ),
    innings,
    current,
    statusLine: clampText(statusLine, 300),
    resultText: clampOptText(scorecard.result ?? null, 300),
    startedAt: clampText(scorecard.createdAt, 40),
  };
}
