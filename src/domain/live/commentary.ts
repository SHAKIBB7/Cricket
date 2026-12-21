/**
 * Phase 2.1 — auto ball-by-ball text commentary (EN + BN).
 *
 * The long-form sibling of ballText.ts: ballText renders the compact
 * factual feed label ("FOUR! Rahim finds the boundary"), this module
 * renders broadcast-style commentary lines from the SAME BALL_SCORED
 * payloads, plus the running context the caller supplies per ball
 * (score after the ball, the striker's personal score, innings
 * position). It is a pure function of (payloads, context) — no new
 * snapshot fields: a consumer that already walks the payloads (the
 * snapshot builder's replayDetail walk, or the viewer's feed) can
 * supply the context from the walk it already does.
 *
 * Determinism is a hard requirement (tests, replays, re-renders):
 * template variety rotates on a stable hash of (over, ball, striker),
 * never Math.random — same input, same lines, forever.
 *
 * Total function: malformed or partial payloads degrade to a generic
 * factual line; nothing here throws.
 */

import type { BallScoredPayload } from './ballText';

export type CommentaryKind =
  | 'four'
  | 'six'
  | 'wicket'
  | 'milestone'
  | 'wide'
  | 'noball'
  | 'runs'
  | 'dot'
  | 'overEnd'
  | 'bowlerRetiredHurt';

export interface CommentaryEntry {
  /** Broadcast over notation of the ball, e.g. "16.3" (an over-end
   * summary carries the completed over's ".6" text). */
  overText: string;
  kind: CommentaryKind;
  en: string;
  bn: string;
}

/** The ballInput sub-object the engine nests in every BALL_SCORED
 * payload (fielder + who-was-out live only there). */
export interface CommentaryBallInput {
  runsScored?: number;
  isWide?: boolean;
  isNoBall?: boolean;
  isByes?: boolean;
  isLegByes?: boolean;
  isWicket?: boolean;
  dismissalType?: string;
  fielderName?: string;
  isStrikerOut?: boolean;
  isRetiredHurt?: boolean;
  shotZone?: number;
}

/** A BALL_SCORED payload as the engine actually emits it: the flat
 * BallScoredPayload stamps plus the nested ballInput and the
 * after-ball score/wickets the emit already carries. */
export type CommentaryBallPayload = BallScoredPayload & {
  ballInput?: CommentaryBallInput;
  /** Team runs after this ball (engine emit stamp). */
  score?: number;
  /** Team wickets after this ball (engine emit stamp). */
  wickets?: number;
};

/** Running state AFTER the ball, supplied by the caller's walk. */
export interface CommentaryBallContext {
  /** Team runs after the ball. */
  teamRuns: number;
  /** Team wickets after the ball. */
  teamWickets: number;
  /** The striker's personal runs after the ball (per-batter — two
   * same-named batters never share a counter because the caller
   * tracks each batter's own innings line). */
  strikerRuns: number;
  /** Balls faced by the striker after the ball. */
  strikerBalls: number;
  /** 1-based over in progress. */
  overNumber: number;
  /** Broadcast ball part within the over (1–6; extras are announced
   * against the next legal ball, mirroring ballEventViews). */
  ballInOver: number;
  /** True when this ball completed the over (sixth legal ball). */
  isLastBallOfOver: boolean;
  /** Crease partner, for over-end summaries. */
  nonStrikerName?: string;
  nonStrikerRuns?: number;
  nonStrikerBalls?: number;
  /** The bowler's innings wicket tally AFTER this ball — enables
   * the 3-fer / 5-fer clause on wicket lines. */
  bowlerWickets?: number;
  /** Batting team name, for landmark / summary lines. */
  teamName?: string;
}

export type CommentaryContextProvider = (
  payload: CommentaryBallPayload,
  index: number,
) => CommentaryBallContext;

export interface BuildCommentaryOptions {
  /** Append a closing innings summary line after the last ball. */
  inningsComplete?: boolean;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

/** Latin digits → Bengali digits (mirrors MatchNarrativeEngine's
 * module-private converter; no shared export exists in the repo). */
export function toBnDigits(value: number | string): string {
  return String(value).replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)]);
}

/** FNV-1a — stable across runs and platforms, unlike Math.random. */
function stableHash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function pick<T>(variants: readonly T[], seed: string): T {
  return variants[stableHash(seed) % variants.length];
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function name(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

/** Shot-zone direction phrases (wagonWheel SHOT_ZONE_NAMES order:
 * 0 Third Man · 1 Point · 2 Cover · 3 Long Off · 4 Long On ·
 * 5 Midwicket · 6 Square Leg · 7 Fine Leg). */
const ZONE_EN = [
  'down to third man',
  'through point',
  'through the covers',
  'down the ground past long-off',
  'down the ground past long-on',
  'through midwicket',
  'behind square leg',
  'down to fine leg',
] as const;
const ZONE_BN = [
  'থার্ড ম্যান দিয়ে',
  'পয়েন্ট দিয়ে',
  'কভার দিয়ে',
  'লং অফ দিয়ে',
  'লং অন দিয়ে',
  'মিডউইকেট দিয়ে',
  'স্কয়ার লেগ দিয়ে',
  'ফাইন লেগ দিয়ে',
] as const;

function zonePhrase(zone: unknown, bn: boolean): string {
  if (typeof zone !== 'number' || zone < 0 || zone > 7) return '';
  return bn ? ZONE_BN[zone] : ZONE_EN[zone];
}

/* ------------------------------------------------------------------ */
/* Per-ball line construction                                          */
/* ------------------------------------------------------------------ */

interface BallFacts {
  striker: string;
  bowler: string;
  dismissed: string;
  fielder: string | null;
  runsScored: number;
  totalGained: number;
  credited: number;
  isWide: boolean;
  isNoBall: boolean;
  isByes: boolean;
  isLegByes: boolean;
  isWicket: boolean;
  isRetiredHurt: boolean;
  dismissalType: string;
  strikerOut: boolean | null;
  zone: number | undefined;
}

function factsOf(p: CommentaryBallPayload): BallFacts {
  const bi = p.ballInput ?? {};
  const striker = name(p.striker, 'Batter');
  const dismissalType = String(p.dismissalType ?? bi.dismissalType ?? '');
  const retiredHurt =
    bi.isRetiredHurt === true || dismissalType === 'Retired Hurt' || dismissalType === 'Retire Hurt';
  return {
    striker,
    bowler: name(p.bowler, 'Bowler'),
    dismissed: name(p.dismissedBatter, striker),
    fielder: typeof bi.fielderName === 'string' && bi.fielderName.trim() ? bi.fielderName.trim() : null,
    runsScored: num(p.runsScored ?? bi.runsScored),
    totalGained: num(p.totalRunsGained, num(p.runsScored ?? bi.runsScored)),
    // Bat-credit mirrors the engine / replayDetail: everything off
    // the bat except wides, byes and leg-byes.
    credited: p.isWide || p.isByes || p.isLegByes ? 0 : num(p.runsScored ?? bi.runsScored),
    isWide: !!(p.isWide ?? bi.isWide),
    isNoBall: !!(p.isNoBall ?? bi.isNoBall),
    isByes: !!(p.isByes ?? bi.isByes),
    isLegByes: !!(p.isLegByes ?? bi.isLegByes),
    isWicket: !retiredHurt && !!(p.isWicket ?? bi.isWicket),
    isRetiredHurt: retiredHurt,
    dismissalType,
    strikerOut: typeof bi.isStrikerOut === 'boolean' ? bi.isStrikerOut : null,
    zone: typeof p.shotZone === 'number' ? p.shotZone : bi.shotZone,
  };
}

interface Milestones {
  batter: 50 | 100 | null;
  team: 100 | 150 | 200 | null;
}

function milestonesOf(f: BallFacts, ctx: CommentaryBallContext): Milestones {
  const beforeBat = ctx.strikerRuns - f.credited;
  const batter =
    beforeBat < 100 && ctx.strikerRuns >= 100
      ? 100
      : beforeBat < 50 && ctx.strikerRuns >= 50
        ? 50
        : null;
  const beforeTeam = ctx.teamRuns - f.totalGained;
  const team =
    beforeTeam < 200 && ctx.teamRuns >= 200
      ? 200
      : beforeTeam < 150 && ctx.teamRuns >= 150
        ? 150
        : beforeTeam < 100 && ctx.teamRuns >= 100
          ? 100
          : null;
  return { batter, team };
}

function scoreSuffix(f: BallFacts, ctx: CommentaryBallContext, bn: boolean): string {
  const team = ctx.teamName;
  if (bn) {
    const s = `${toBnDigits(ctx.teamRuns)}/${toBnDigits(ctx.teamWickets)}`;
    return team ? ` ${team} ${s}` : ` স্কোর ${s}`;
  }
  return team ? ` ${team} ${ctx.teamRuns}/${ctx.teamWickets}` : ` Score ${ctx.teamRuns}/${ctx.teamWickets}`;
}

/** Bug Hunt 8 W7: team landmark suffix for balls whose line is
 * led by something else (wide / no-ball / wicket). */
function teamLandmarkSuffix(ctx: CommentaryBallContext, ms: Milestones): { en: string; bn: string } {
  if (!ms.team) return { en: '', bn: '' };
  const team = ctx.teamName ?? 'The batting side';
  return {
    en: ` ${team} pass ${ms.team} — now ${ctx.teamRuns}/${ctx.teamWickets}.`,
    bn: ` ${ctx.teamName ?? 'ব্যাটিং দল'}-এর ${toBnDigits(ms.team)} পূর্ণ হলো — এখন ${toBnDigits(ctx.teamRuns)}/${toBnDigits(ctx.teamWickets)}।`,
  };
}

function wicketLine(f: BallFacts, ctx: CommentaryBallContext, ms: Milestones): { en: string; bn: string } {
  const { striker, bowler, dismissed, fielder } = f;
  let en: string;
  let bn: string;
  switch (f.dismissalType) {
    case 'Bowled':
      en = `OUT! Bowled him — ${bowler} shatters the stumps of ${dismissed}!`;
      bn = `আউট! বোল্ড — ${bowler}-এর বলে স্টাম্প উড়ে গেল ${dismissed}-এর!`;
      break;
    case 'Caught':
      en = fielder
        ? `OUT! ${dismissed} holes out to ${fielder} off ${bowler}.`
        : `OUT! Caught — ${bowler} gets ${dismissed}.`;
      bn = fielder
        ? `আউট! ${bowler}-এর বলে ${fielder}-এর হাতে ক্যাচ দিলেন ${dismissed}।`
        : `আউট! ক্যাচ আউট হলেন ${dismissed} — উইকেট পেলেন ${bowler}।`;
      break;
    case 'LBW':
      en = `OUT! LBW — ${bowler} traps ${dismissed} right in front!`;
      bn = `আউট! এলবিডব্লিউ — ${bowler}-এর বলে প্যাডে আটকে গেলেন ${dismissed}।`;
      break;
    case 'Run Out': {
      const nonStriker = f.strikerOut === false;
      en = nonStriker
        ? `OUT! Run out — ${dismissed}, the non-striker, is well short${fielder ? ` after the throw from ${fielder}` : ''}!`
        : `OUT! Run out — ${dismissed} is short of the crease${fielder ? `, beaten by the throw from ${fielder}` : ''}!`;
      bn = nonStriker
        ? `আউট! রান আউট — নন-স্ট্রাইকার ${dismissed} ক্রিজে পৌঁছাতেই পারলেন না${fielder ? `, ${fielder}-এর থ্রোতে` : ''}!`
        : `আউট! রান আউট — ক্রিজে পৌঁছাতে পারলেন না ${dismissed}${fielder ? `, ${fielder}-এর থ্রোতে` : ''}!`;
      break;
    }
    case 'Stumped':
      en = `OUT! Stumped — ${dismissed} is drawn out of the crease by ${bowler}${fielder ? ` and ${fielder} whips the bails off` : ''}!`;
      bn = `আউট! স্টাম্পড — ${bowler}-এর বলে ক্রিজ ছেড়ে বেরিয়ে গেলেন ${dismissed}${fielder ? `, বেল ফেলে দিলেন ${fielder}` : ''}!`;
      break;
    case 'Hit Wicket':
      en = `OUT! Hit wicket — ${dismissed} disturbs his own stumps off ${bowler}.`;
      bn = `আউট! হিট উইকেট — ${bowler}-এর বলে নিজের স্টাম্পেই লেগে গেল ${dismissed}-এর!`;
      break;
    case 'Retired Out':
    case 'Retire Out':
      en = `${dismissed} retires out — a tactical change by the batting side.`;
      bn = `${dismissed} রিটায়ার্ড আউট — ব্যাটিং দলের কৌশলগত বদলি।`;
      break;
    case 'Obstructing the Field':
      en = `OUT! Obstructing the field — ${dismissed} has to go.`;
      bn = `আউট! অবস্ট্রাক্টিং দ্য ফিল্ড — ফিরে যেতে হচ্ছে ${dismissed}-কে।`;
      break;
    default:
      en = `OUT! ${dismissed} has to go — ${bowler} strikes!`;
      bn = `আউট! ফিরে গেলেন ${dismissed} — উইকেট পেলেন ${bowler}।`;
      break;
  }
  // A batter can cross a milestone on the very ball that gets him
  // out (completed runs before a run out) — credit it in the line.
  // Bug Hunt 8 W7: the milestone is the STRIKER's (ctx.strikerRuns);
  // on a non-striker run-out it must not be attributed to the
  // dismissed batter.
  if (ms.batter) {
    if (dismissed === striker) {
      en += ` He had just brought up his ${ms.batter === 100 ? 'hundred' : 'fifty'}.`;
      bn += ` এই বলেই পূর্ণ করেছিলেন নিজের ${ms.batter === 100 ? 'সেঞ্চুরি' : 'ফিফটি'}।`;
    } else {
      en += ` ${striker} had just brought up his ${ms.batter === 100 ? 'hundred' : 'fifty'}.`;
      bn += ` এই বলেই ${striker} পূর্ণ করেছিলেন নিজের ${ms.batter === 100 ? 'সেঞ্চুরি' : 'ফিফটি'}।`;
    }
  }
  const teamSuffix = teamLandmarkSuffix(ctx, ms);
  en += teamSuffix.en;
  bn += teamSuffix.bn;
  // Bowler tallies (run outs / retired-out are not the bowler's).
  const bowlerCredited =
    f.dismissalType !== 'Run Out' && f.dismissalType !== 'Retired Out' && f.dismissalType !== 'Retire Out';
  if (bowlerCredited && ctx.bowlerWickets === 5) {
    en += ` FIVE wickets for ${bowler} — a five-fer!`;
    bn += ` ${bowler}-এর পাঁচ উইকেট পূর্ণ — ফাইভ-ফার!`;
  } else if (bowlerCredited && ctx.bowlerWickets === 3) {
    en += ` That is three wickets now for ${bowler}.`;
    bn += ` এটি ${bowler}-এর তৃতীয় উইকেট।`;
  }
  en += ` —${scoreSuffix(f, ctx, false)}.`;
  bn += ` —${scoreSuffix(f, ctx, true)}।`;
  return { en, bn };
}

function ballLine(
  f: BallFacts,
  ctx: CommentaryBallContext,
  ms: Milestones,
  seed: string,
): { kind: CommentaryKind; en: string; bn: string } {
  const { striker, bowler } = f;

  if (f.isRetiredHurt) {
    return {
      kind: f.runsScored > 0 ? 'runs' : 'dot',
      en: `${f.dismissed} retires hurt — hopefully nothing serious. Play continues with a new batter.`,
      bn: `${f.dismissed} আঘাত পেয়ে মাঠ ছাড়লেন (রিটায়ার্ড হার্ট) — আশা করি গুরুতর নয়।`,
    };
  }
  if (f.isWicket) return { kind: 'wicket', ...wicketLine(f, ctx, ms) };

  if (f.isWide) {
    const total = Math.max(1, f.totalGained);
    const teamSuffix = teamLandmarkSuffix(ctx, ms);
    return {
      kind: 'wide',
      en:
        (total > 1
          ? `Wide from ${bowler} — and they run ${total - 1} more, ${total} runs added in all.`
          : `Wide called — ${bowler} strays, one run to the total.`) + teamSuffix.en,
      bn:
        (total > 1
          ? `${bowler}-এর ওয়াইড — আরও ${toBnDigits(total - 1)} রান দৌড়ে, মোট ${toBnDigits(total)} রান যোগ হলো।`
          : `ওয়াইড বল — ${bowler}-এর বল লাইনের বাইরে, ১ রান যোগ হলো।`) + teamSuffix.bn,
    };
  }

  if (f.isNoBall) {
    const bat = f.runsScored;
    let en =
      bat > 0
        ? `No ball! ${bowler} oversteps — and ${striker} takes ${bat} run${bat === 1 ? '' : 's'} off it. Free hit coming up.`
        : `No ball called on ${bowler} — overstepped. Free hit coming up.`;
    let bn =
      bat > 0
        ? `নো বল! ${bowler} লাইন ছাড়িয়ে গেলেন — আর ব্যাট থেকে ${toBnDigits(bat)} রান নিলেন ${striker}। সামনে ফ্রি হিট।`
        : `নো বল — ${bowler} পা ফেললেন লাইনের বাইরে। সামনে ফ্রি হিট।`;
    if (ms.batter) {
      en += ` And that brings up ${ms.batter === 100 ? 'a HUNDRED' : 'FIFTY'} for ${striker} — ${ctx.strikerRuns} off ${ctx.strikerBalls} balls!`;
      bn += ` আর এতেই ${striker}-এর ${ms.batter === 100 ? 'সেঞ্চুরি' : 'ফিফটি'} পূর্ণ — ${toBnDigits(ctx.strikerBalls)} বলে ${toBnDigits(ctx.strikerRuns)} রান!`;
    }
    const teamSuffix = teamLandmarkSuffix(ctx, ms);
    en += teamSuffix.en;
    bn += teamSuffix.bn;
    return { kind: 'noball', en, bn };
  }

  // Batter milestone on a scoring ball leads the line (mockup rule:
  // the fifty ball reads as the milestone line, boundary included).
  if (ms.batter) {
    const landmark = ms.batter;
    const boundary =
      f.credited === 4 ? 'four' : f.credited === 6 ? 'six' : null;
    return {
      kind: 'milestone',
      en:
        landmark === 100
          ? `HUNDRED! ${striker} reaches a century — ${ctx.strikerRuns} off ${ctx.strikerBalls} balls${boundary ? `, brought up with a ${boundary === 'four' ? 'boundary' : 'maximum'}` : ''}!`
          : `FIFTY for ${striker}! ${ctx.strikerRuns} off ${ctx.strikerBalls} balls${boundary ? ` — brought up with a ${boundary === 'four' ? 'boundary' : 'maximum'}` : ''} — a fine knock.`,
      bn:
        landmark === 100
          ? `সেঞ্চুরি! ${striker}-এর শতক — ${toBnDigits(ctx.strikerBalls)} বলে ${toBnDigits(ctx.strikerRuns)} রান${boundary ? `, ${boundary === 'four' ? 'চার মেরেই' : 'ছক্কা মেরেই'} পূর্ণ করলেন` : ''}!`
          : `ফিফটি! ${striker}-এর অর্ধশতক — ${toBnDigits(ctx.strikerBalls)} বলে ${toBnDigits(ctx.strikerRuns)} রান${boundary ? `, ${boundary === 'four' ? 'চারের মেরেই' : 'ছক্কার মেরেই'} পূর্ণ করলেন` : ''}।`,
    };
  }

  if (ms.team) {
    const team = ctx.teamName ?? 'The batting side';
    return {
      kind: 'milestone',
      en: `${team} pass ${ms.team} — now ${ctx.teamRuns}/${ctx.teamWickets}, ${striker} leading the way.`,
      bn: `${ctx.teamName ?? 'ব্যাটিং দল'}-এর ${toBnDigits(ms.team)} পূর্ণ হলো — এখন ${toBnDigits(ctx.teamRuns)}/${toBnDigits(ctx.teamWickets)}।`,
    };
  }

  if (f.isByes || f.isLegByes) {
    const n = f.runsScored;
    return {
      kind: 'runs',
      en: f.isByes
        ? `${n} bye${n === 1 ? '' : 's'} — ${striker} is beaten and it runs away past the keeper.`
        : `${n} leg bye${n === 1 ? '' : 's'} — off the pad of ${striker}, they scamper through.`,
      bn: f.isByes
        ? `${toBnDigits(n)} বাই — ${striker} বিট হলেন, বল কিপারকে ফাঁকি দিয়ে চলে গেল।`
        : `${toBnDigits(n)} লেগ বাই — ${striker}-এর প্যাডে লেগে বল গেল, দৌড়ে রান পূর্ণ।`,
    };
  }

  const zoneEn = zonePhrase(f.zone, false);
  const zoneBn = zonePhrase(f.zone, true);

  if (f.credited === 4) {
    return {
      kind: 'four',
      ...pick(
        [
          {
            en: `FOUR! ${striker} finds the boundary off ${bowler}${zoneEn ? `, ${zoneEn}` : ''}!`,
            bn: `FOUR! ${bowler}-এর বল${zoneBn ? ` ${zoneBn}` : ''} — চার মারলেন ${striker}!`,
          },
          {
            en: `Cracked away — FOUR for ${striker}${zoneEn ? `, ${zoneEn}` : ''}! ${bowler} pays for the width.`,
            bn: `দারুণ শট! ${zoneBn ? `${zoneBn} ` : ''}FOUR মারলেন ${striker} — ${bowler}-এর বল পেল শাস্তি।`,
          },
          {
            en: `Boundary! ${striker} puts ${bowler} away${zoneEn ? ` ${zoneEn}` : ''} — four runs.`,
            bn: `বাউন্ডারি! ${bowler}-এর বল${zoneBn ? ` ${zoneBn}` : ''} পাঠিয়ে দিলেন ${striker} — চার রান।`,
          },
        ],
        seed,
      ),
    };
  }

  if (f.credited === 6) {
    return {
      kind: 'six',
      ...pick(
        [
          {
            en: `SIX! ${striker} launches ${bowler}${zoneEn ? ` ${zoneEn}` : ''} — maximum!`,
            bn: `SIX! ${bowler}-এর বলে${zoneBn ? ` ${zoneBn}` : ''} বিশাল ছক্কা ${striker}-এর!`,
          },
          {
            en: `Huge! ${striker} goes big off ${bowler}${zoneEn ? `, ${zoneEn}` : ''} — all the way!`,
            bn: `কী শট! ${bowler}-এর বল${zoneBn ? ` ${zoneBn}` : ''} উড়িয়ে দিলেন ${striker} — ছক্কা!`,
          },
        ],
        seed,
      ),
    };
  }

  if (f.credited === 0) {
    return {
      kind: 'dot',
      ...pick(
        [
          {
            en: `Dot ball — ${bowler} to ${striker}, no run.`,
            bn: `ডট বল — ${bowler}-এর বলে ${striker} কোনো রান পেলেন না।`,
          },
          {
            en: `Beaten! ${striker} cannot get ${bowler} away.`,
            bn: `${bowler}-এর আঁটসাঁট বল — ${striker} শুধু ঠেকাতে পারলেন।`,
          },
          {
            en: `Tight from ${bowler}, ${striker} can only defend.`,
            bn: `কোনো রান নয় — ${striker}-কে চাপে রাখলেন ${bowler}।`,
          },
        ],
        seed,
      ),
    };
  }

  // 1–3 runs off the bat (5s land here too — a run five).
  const n = f.credited;
  if (n === 1) {
    return {
      kind: 'runs',
      ...pick(
        [
          {
            en: `Worked away by ${striker} off ${bowler} — one run, strike rotates.`,
            bn: `${striker} ঠেলে দিলেন ${bowler}-এর বল — ১ রান, strike ঘুরল।`,
          },
          {
            en: `${striker} nudges it into the gap for a single.`,
            bn: `ফাঁকে ঠেলে single নিলেন ${striker}।`,
          },
        ],
        seed,
      ),
    };
  }
  return {
    kind: 'runs',
    ...pick(
      [
        {
          en: `Good running — ${n} runs for ${striker} off ${bowler}.`,
          bn: `ভালো দৌড় — ${bowler}-এর বলে ${toBnDigits(n)} রান নিলেন ${striker}।`,
        },
        {
          en: `${n} more — ${striker} and his partner run hard between the wickets.`,
          bn: `আরও ${toBnDigits(n)} রান — দুই প্রান্তেই দ্রুত দৌড়ালেন ${striker} ও সঙ্গী।`,
        },
      ],
      seed,
    ),
  };
}

function overEndEntry(overText: string, ctx: CommentaryBallContext, f: BallFacts): CommentaryEntry {
  const team = ctx.teamName;
  const pairEn =
    ctx.nonStrikerName && typeof ctx.nonStrikerRuns === 'number'
      ? ` ${f.striker} ${ctx.strikerRuns}* (${ctx.strikerBalls}) and ${ctx.nonStrikerName} ${ctx.nonStrikerRuns} (${ctx.nonStrikerBalls ?? 0}) at the crease.`
      : '';
  const pairBn =
    ctx.nonStrikerName && typeof ctx.nonStrikerRuns === 'number'
      ? ` ক্রিজে আছেন ${f.striker} ${toBnDigits(ctx.strikerRuns)}* (${toBnDigits(ctx.strikerBalls)}) ও ${ctx.nonStrikerName} ${toBnDigits(ctx.nonStrikerRuns)} (${toBnDigits(ctx.nonStrikerBalls ?? 0)})।`
      : '';
  return {
    overText,
    kind: 'overEnd',
    en: `End of over ${ctx.overNumber} — ${team ? `${team} ` : ''}${ctx.teamRuns}/${ctx.teamWickets}.${pairEn}`,
    bn: `ওভার ${toBnDigits(ctx.overNumber)} শেষ — ${team ? `${team} ` : ''}${toBnDigits(ctx.teamRuns)}/${toBnDigits(ctx.teamWickets)}।${pairBn}`,
  };
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

function safeContext(
  provider: CommentaryContextProvider,
  p: CommentaryBallPayload,
  index: number,
): CommentaryBallContext {
  let ctx: Partial<CommentaryBallContext> | undefined;
  try {
    ctx = provider(p, index);
  } catch {
    ctx = undefined;
  }
  const overNumber = num(ctx?.overNumber, num(p.overNumber, 1));
  return {
    teamRuns: num(ctx?.teamRuns, num(p.score)),
    teamWickets: num(ctx?.teamWickets, num(p.wickets)),
    strikerRuns: num(ctx?.strikerRuns),
    strikerBalls: num(ctx?.strikerBalls),
    overNumber,
    ballInOver: Math.min(6, Math.max(1, num(ctx?.ballInOver, 1))),
    isLastBallOfOver: ctx?.isLastBallOfOver === true,
    nonStrikerName: ctx?.nonStrikerName,
    nonStrikerRuns: ctx?.nonStrikerRuns,
    nonStrikerBalls: ctx?.nonStrikerBalls,
    bowlerWickets: ctx?.bowlerWickets,
    teamName: ctx?.teamName,
  };
}

/**
 * Build the full commentary for one innings, in delivery order:
 * one entry per ball, an 'overEnd' summary after each completed
 * over, and — with `options.inningsComplete` — a closing line.
 */
export function buildCommentary(
  payloads: readonly CommentaryBallPayload[],
  contextFor: CommentaryContextProvider,
  options: BuildCommentaryOptions = {},
): CommentaryEntry[] {
  const entries: CommentaryEntry[] = [];
  if (!Array.isArray(payloads)) return entries;

  let lastCtx: CommentaryBallContext | null = null;
  let lastFacts: BallFacts | null = null;
  let lastOverText = '0.0';

  for (let i = 0; i < payloads.length; i++) {
    const p = payloads[i] ?? ({} as CommentaryBallPayload);
    const ctx = safeContext(contextFor, p, i);
    const f = factsOf(p);
    const overText = `${ctx.overNumber - 1}.${ctx.ballInOver}`;
    const seed = `${ctx.overNumber}.${ctx.ballInOver}|${f.striker}|${f.bowler}`;
    const ms = milestonesOf(f, ctx);
    let line: { kind: CommentaryKind; en: string; bn: string };
    try {
      line = ballLine(f, ctx, ms, seed);
    } catch {
      line = {
        kind: 'dot',
        en: `Play continues — ${f.striker} faces ${f.bowler}.`,
        bn: `খেলা চলছে — ${f.bowler}-এর বলের মুখোমুখি ${f.striker}।`,
      };
    }
    entries.push({ overText, kind: line.kind, en: line.en, bn: line.bn });
    lastCtx = ctx;
    lastFacts = f;
    lastOverText = overText;

    if (ctx.isLastBallOfOver) {
      entries.push(overEndEntry(`${ctx.overNumber - 1}.6`, ctx, f));
    }
  }

  if (options.inningsComplete && lastCtx && lastFacts) {
    const team = lastCtx.teamName;
    entries.push({
      overText: lastOverText,
      kind: 'overEnd',
      en: `Innings complete — ${team ? `${team} finish on ` : 'the innings ends at '}${lastCtx.teamRuns}/${lastCtx.teamWickets}.`,
      bn: `ইনিংস শেষ — ${team ? `${team}-এর সংগ্রহ ` : 'ইনিংসের সংগ্রহ '}${toBnDigits(lastCtx.teamRuns)}/${toBnDigits(lastCtx.teamWickets)}।`,
    });
  }

  return entries;
}

/** Bowler retired hurt mid-over (2026-12-21 long-press menu):
 * broadcast line naming the injured bowler and who completes
 * the over, EN + BN. Pure and total. */
export function bowlerRetiredHurtCommentary(
  injuredName: string,
  replacementName: string,
): { en: string; bn: string } {
  const injured = (injuredName || '').trim() || 'The bowler';
  const replacement = (replacementName || '').trim() || 'A new bowler';
  return {
    en: `${injured} is injured and cannot continue — ${replacement} to complete the over.`,
    bn: `${injured} আহত, আর বল করতে পারছেন না — ওভার শেষ করতে আসছেন ${replacement}।`,
  };
}
