/**
 * CricketFormatters & Mathematical Functions
 * Directly ported from Flutter's CricketFormatters, REUSABLE_LOGIC_GUIDE_BN.md,
 * and DotBallAnalytics with 100% mathematical fidelity.
 */

export function strikeRate(runs: number, balls: number): number {
 if (balls <= 0) return 0.0;
 return Number(((runs / balls) * 100).toFixed(1));
}

export function economyRate(runs: number, balls: number): number {
 if (balls <= 0) return 0.0;
 return Number((runs / (balls / 6.0)).toFixed(2));
}

export function oversString(balls: number): string {
 if (balls <= 0) return '0.0';
 const overs = Math.floor(balls / 6);
 const remainder = balls % 6;
 return `${overs}.${remainder}`;
}

export function ballsFromOversString(oversStr: string | null | undefined): number {
 if (!oversStr) return 0;
 const parts = oversStr.toString().trim().split('.');
 const overs = parseInt(parts[0], 10) || 0;
 const balls = parts.length > 1 ? parseInt(parts[1], 10) || 0 : 0;
 return overs * 6 + balls;
}

export function currentRunRate(runs: number, balls: number): number {
 if (balls <= 0) return 0.0;
 return Number((runs / (balls / 6.0)).toFixed(2));
}

export function requiredRunRate(neededRuns: number, remainingBalls: number): number {
 if (neededRuns <= 0) return 0.0;
 if (remainingBalls <= 0) return 99.99;
 return Number((neededRuns / (remainingBalls / 6.0)).toFixed(2));
}

/**
 * Batting position standard label mapper (0-indexed)
 */
export function getBattingPosition(index: number): string {
 switch (index) {
 case 0:
 return 'Opener No. 1';
 case 1:
 return 'Opener No. 2';
 case 2:
 return 'One Down No. 3';
 case 3:
 return 'Two Down No. 4';
 case 4:
 return 'Middle Order No. 5';
 case 5:
 return 'Middle Order No. 6';
 case 6:
 return 'Finisher No. 7';
 case 7:
 return 'Lower Order No. 8';
 case 8:
 return 'Tailender No. 9';
 case 9:
 return 'Tailender No. 10';
 case 10:
 return 'Tailender No. 11';
 default:
 return `Batsman ${index + 1}`;
 }
}

/**
 * Cleans player name by stripping embedded dismissal notes or not-out '*' marks,
 * while preserving batting-position tags (e.g."(No. 3)").
 */
export function cleanPlayerName(name: string | null | undefined): string {
 if (!name) return '';
 let cleaned = name.trim();

 const parenIdx = cleaned.indexOf('(');
 if (parenIdx !== -1) {
 const endParenIdx = cleaned.indexOf(')', parenIdx);
 if (endParenIdx !== -1) {
 const insideParen = cleaned.substring(parenIdx + 1, endParenIdx).trim();
 const isBattingOrderTag = /^no\.?\s*\d+$/i.test(insideParen);
 if (!isBattingOrderTag) {
 cleaned = cleaned.substring(0, parenIdx).trim();
 }
 }
 }

 if (cleaned.endsWith('*')) {
 cleaned = cleaned.substring(0, cleaned.length - 1).trim();
 }

 return cleaned;
}

/**
 * THE canonical player-identity key (2026-12-07 name-key fix).
 *
 * Every player-identity comparison or grouping in the app — career
 * aggregation, the identity index, MoM candidate keying, pickers,
 * rename matching, squad dedupe — must compare names through this
 * function, never through raw `===` or ad-hoc `.toLowerCase()` folds.
 * It folds exactly the differences that are accidents of typing,
 * not identity:
 *
 *   cleanPlayerName (dismissal notes / '*' stripped)
 *   → Unicode NFKC normalisation (full-width / compatibility forms)
 *   → internal whitespace runs collapsed to a single space
 *   → trim
 *   → locale-independent Unicode case fold (toLowerCase)
 *
 * So "TAIMUR", "taimur", "Taimur " and "Md  Taimur" / "Md Taimur"
 * all key the same person, while scripts without case (e.g.
 * Bengali) pass through unchanged apart from whitespace and
 * normalisation. The key is for MATCHING ONLY: display names are
 * never mutated by it, and a stable playerId — when a record
 * carries one — always outranks any name key. The function is
 * total (null/undefined → '') and idempotent:
 * playerNameKey(playerNameKey(x)) === playerNameKey(x).
 */
export function playerNameKey(name: string | null | undefined): string {
 if (!name) return '';
 return cleanPlayerName(name.normalize('NFKC'))
 .normalize('NFKC')
 .replace(/\s+/g, ' ')
 .trim()
 .toLowerCase();
 // (Bug Hunt 7, 2026-12-08: normalising BEFORE cleaning lets the
 // cleaner see full-width brackets "（…）" as the ASCII '(' it
 // scans for, so an imported dismissal note in full-width form no
 // longer survives into the key. The "(No. n)" batting-position tag
 // stays part of the key — that is the deliberate, pinned decision
 // of the 2026-12-07 name-key fix, not a defect.)
}

/**
 * The canonical TEAM-identity key (Bug Hunt 7, 2026-12-08). Team
 * strings deserve the same folding player names got in the
 * 2026-12-07 name-key fix — "Hungry XI" vs "Hungry  XI" (double
 * space, trailing space, case variant) is one team, and any engine
 * that keys candidates by team must not split a player's record
 * across the two spellings. Same pipeline as playerNameKey.
 */
export function teamNameKey(name: string | null | undefined): string {
 return playerNameKey(name);
}

/**
 * Splits a fall-of-wicket fielder credit into the individual
 * fielders it names. A run out is often credited jointly —
 * "SMITH / JONES", "SMITH & JONES", "SMITH, JONES" — and every
 * named fielder earns the credit. Shared by the Man-of-the-Match
 * fielding extraction and the career fielding aggregation (Bug
 * Hunt 6 BH6-28: the career path used to credit the raw joint
 * string, inventing a phantom "SMITH / JONES" player and
 * crediting neither fielder).
 */
export function splitFielderCredit(rawFielder: string | null | undefined): string[] {
 if (!rawFielder) return [];
 return rawFielder
 .split(/[/&,]/)
 .map((s) => cleanPlayerName(s))
 .filter(Boolean);
}

/**
 * Standard Match Result Evaluators (MCC Law 16)
 */
export function isMatchTie(scorecard: {
  resultType?: string;
  result?: string;
  winner?: string;
  status?: string;
}): boolean {
  if (scorecard.resultType === 'NO_RESULT' || scorecard.status === 'ABANDONED') return false;
  if (scorecard.resultType === 'TIE') return true;
  if (scorecard.result === 'Match Tied') return true;
  if (scorecard.winner === 'Both Teams') return true;
  if (scorecard.status === 'COMPLETED' && !scorecard.winner && scorecard.resultType !== 'NO_RESULT') return true;
  return false;
}

export function isMatchNoResult(scorecard: {
  resultType?: string;
  status?: string;
  result?: string;
}): boolean {
  if (scorecard.resultType === 'NO_RESULT') return true;
  if (scorecard.status === 'ABANDONED') return true;
  if (scorecard.result && /no result|abandoned/i.test(scorecard.result)) return true;
  return false;
}

export function isMatchWin(scorecard: {
  resultType?: string;
  winner?: string;
}): boolean {
  if (scorecard.resultType === 'WIN') return true;
  return Boolean(scorecard.winner && scorecard.winner !== 'Both Teams');
}
