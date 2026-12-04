import { describe, expect, it } from 'vitest';
import {
  buildCommentary,
  type CommentaryBallContext,
  type CommentaryBallPayload,
  type CommentaryEntry,
} from '../domain/live/commentary';

/**
 * Phase 2.1 — auto commentary. Staging mirrors the engine's real
 * BALL_SCORED emit: flat stamps on the payload, fielder/isStrikerOut
 * nested in ballInput, and a context provider standing in for the
 * caller's replay walk (score + striker's line AFTER each ball).
 */

const BN_SCRIPT = /[\u0980-\u09FF]/;

interface Spec {
  p?: Partial<CommentaryBallPayload>;
  c?: Partial<CommentaryBallContext>;
}

function run(specs: Spec[], options?: { inningsComplete?: boolean }): CommentaryEntry[] {
  const payloads: CommentaryBallPayload[] = specs.map((s) => ({
    overNumber: 1,
    runsScored: 0,
    totalRunsGained: 0,
    isLegalBall: true,
    striker: 'Rahim',
    bowler: 'Alamin',
    ...s.p,
  }));
  const contexts: CommentaryBallContext[] = specs.map((s, i) => ({
    teamRuns: 0,
    teamWickets: 0,
    strikerRuns: 0,
    strikerBalls: 0,
    overNumber: 1,
    ballInOver: (i % 6) + 1,
    isLastBallOfOver: false,
    teamName: 'HUNGRY XI',
    ...s.c,
  }));
  return buildCommentary(payloads, (_p, i) => contexts[i], options);
}

function expectBn(entry: CommentaryEntry) {
  expect(entry.bn).toMatch(BN_SCRIPT);
  expect(entry.en.length).toBeGreaterThan(0);
}

describe('commentary — outcome kinds, both languages', () => {
  it('dot ball', () => {
    const [e] = run([{ p: { runsScored: 0 }, c: { strikerBalls: 1 } }]);
    expect(e.kind).toBe('dot');
    expect(e.en).toMatch(/Dot ball|Beaten|Tight/);
    expectBn(e);
    // Every rotated variant names at least one of the two players.
    expect(e.bn.includes('Rahim') || e.bn.includes('Alamin')).toBe(true);
  });

  it('single and 2/3 runs', () => {
    const [one] = run([{ p: { runsScored: 1, totalRunsGained: 1 }, c: { strikerRuns: 1, strikerBalls: 1 } }]);
    expect(one.kind).toBe('runs');
    expect(one.en).toContain('Rahim');
    expect(one.bn).toContain('১');
    expectBn(one);
    const [two] = run([{ p: { runsScored: 2, totalRunsGained: 2 }, c: { strikerRuns: 2, strikerBalls: 1 } }]);
    expect(two.kind).toBe('runs');
    expect(two.en).toContain('2');
    expect(two.bn).toContain('২');
    const [three] = run([{ p: { runsScored: 3, totalRunsGained: 3 }, c: { strikerRuns: 3, strikerBalls: 1 } }]);
    expect(three.kind).toBe('runs');
    expectBn(three);
  });

  it('FOUR with a shot zone names the direction in both languages', () => {
    const [e] = run([
      { p: { runsScored: 4, totalRunsGained: 4, shotZone: 2 }, c: { strikerRuns: 4, strikerBalls: 1, teamRuns: 4 } },
    ]);
    expect(e.kind).toBe('four');
    expect(e.en).toContain('FOUR');
    expect(e.en).toContain('covers');
    expect(e.bn).toContain('কভার');
    expectBn(e);
  });

  it('SIX', () => {
    const [e] = run([
      { p: { runsScored: 6, totalRunsGained: 6 }, c: { strikerRuns: 6, strikerBalls: 1, teamRuns: 6 } },
    ]);
    expect(e.kind).toBe('six');
    expect(e.en).toMatch(/SIX|Huge/);
    expect(e.bn).toContain('ছক্কা');
    expectBn(e);
  });

  it('wide — single and with extra runs run', () => {
    const [one] = run([{ p: { isWide: true, isLegalBall: false, totalRunsGained: 1 }, c: { teamRuns: 1 } }]);
    expect(one.kind).toBe('wide');
    expect(one.en).toContain('Wide');
    expect(one.bn).toContain('ওয়াইড');
    const [three] = run([{ p: { isWide: true, isLegalBall: false, totalRunsGained: 3 }, c: { teamRuns: 3 } }]);
    expect(three.kind).toBe('wide');
    expect(three.en).toContain('3 runs');
    expect(three.bn).toContain('৩');
  });

  it('no ball — with and without bat runs', () => {
    const [withBat] = run([
      { p: { isNoBall: true, runsScored: 2, totalRunsGained: 3 }, c: { strikerRuns: 2, strikerBalls: 1, teamRuns: 3 } },
    ]);
    expect(withBat.kind).toBe('noball');
    expect(withBat.en).toContain('Free hit');
    expect(withBat.bn).toContain('নো বল');
    expect(withBat.bn).toContain('২');
    const [plain] = run([{ p: { isNoBall: true, runsScored: 0, totalRunsGained: 1 }, c: { teamRuns: 1 } }]);
    expect(plain.kind).toBe('noball');
    expect(plain.en).toContain('No ball');
    expectBn(plain);
  });

  it('byes and leg-byes', () => {
    const [bye] = run([{ p: { isByes: true, runsScored: 2, totalRunsGained: 2 }, c: { teamRuns: 2 } }]);
    expect(bye.kind).toBe('runs');
    expect(bye.en).toContain('bye');
    expect(bye.bn).toContain('বাই');
    const [lb] = run([{ p: { isLegByes: true, runsScored: 1, totalRunsGained: 1 }, c: { teamRuns: 1 } }]);
    expect(lb.kind).toBe('runs');
    expect(lb.en).toContain('leg bye');
    expect(lb.bn).toContain('লেগ বাই');
  });

  it('overText is broadcast notation from the context position', () => {
    const [e] = run([{ p: { runsScored: 1, totalRunsGained: 1 }, c: { overNumber: 17, ballInOver: 3 } }]);
    expect(e.overText).toBe('16.3');
  });
});

describe('commentary — wicket flavours', () => {
  const wicket = (p: Partial<CommentaryBallPayload>, c?: Partial<CommentaryBallContext>) =>
    run([{ p: { isWicket: true, ...p }, c: { teamRuns: 50, teamWickets: 1, ...c } }])[0];

  it('bowled', () => {
    const e = wicket({ dismissalType: 'Bowled', dismissedBatter: 'Shakib' });
    expect(e.kind).toBe('wicket');
    expect(e.en).toContain('Bowled');
    expect(e.en).toContain('Shakib');
    expect(e.bn).toContain('বোল্ড');
    expectBn(e);
  });

  it('caught names the fielder when present, and works without one', () => {
    const withF = wicket({
      dismissalType: 'Caught',
      dismissedBatter: 'Shakib',
      ballInput: { fielderName: 'Robin' },
    });
    expect(withF.en).toContain('Robin');
    expect(withF.bn).toContain('Robin');
    expect(withF.bn).toContain('ক্যাচ');
    const noF = wicket({ dismissalType: 'Caught', dismissedBatter: 'Shakib' });
    expect(noF.en).toContain('Caught');
    expect(noF.bn).toContain('ক্যাচ');
  });

  it('lbw, stumped, hit wicket', () => {
    expect(wicket({ dismissalType: 'LBW', dismissedBatter: 'Tamim' }).bn).toContain('এলবিডব্লিউ');
    expect(wicket({ dismissalType: 'Stumped', dismissedBatter: 'Tamim' }).en).toContain('Stumped');
    expect(wicket({ dismissalType: 'Hit Wicket', dismissedBatter: 'Tamim' }).bn).toContain('হিট উইকেট');
  });

  it('run out of the STRIKER names him as the man out', () => {
    const e = wicket({
      dismissalType: 'Run Out',
      dismissedBatter: 'Rahim',
      striker: 'Rahim',
      ballInput: { isStrikerOut: true, fielderName: 'Robin' },
    });
    expect(e.kind).toBe('wicket');
    expect(e.en).toContain('Run out');
    expect(e.en).toContain('Rahim');
    expect(e.bn).toContain('রান আউট');
  });

  it('run out of the NON-STRIKER names the non-striker, not the striker', () => {
    const e = wicket({
      dismissalType: 'Run Out',
      dismissedBatter: 'Tamim',
      striker: 'Rahim',
      ballInput: { isStrikerOut: false, fielderName: 'Robin' },
    });
    expect(e.en).toContain('Tamim');
    expect(e.en).toContain('non-striker');
    expect(e.bn).toContain('নন-স্ট্রাইকার');
    expect(e.bn).toContain('Tamim');
  });

  it('retired hurt is NOT a wicket line', () => {
    const e = run([
      {
        p: { dismissalType: 'Retired Hurt', dismissedBatter: 'Rahim', ballInput: { isRetiredHurt: true } },
        c: { strikerRuns: 20, strikerBalls: 15 },
      },
    ])[0];
    expect(e.kind).not.toBe('wicket');
    expect(e.en).toContain('retires hurt');
    expect(e.bn).toContain('রিটায়ার্ড হার্ট');
  });

  it("bowler five-fer clause rides the wicket line", () => {
    const e = wicket({ dismissalType: 'Bowled', dismissedBatter: 'Shakib' }, { bowlerWickets: 5 });
    expect(e.en).toContain('FIVE');
    expect(e.bn).toContain('পাঁচ');
  });
});

describe('commentary — milestones', () => {
  it('49 → 50 via a single is a milestone line with Bengali digits', () => {
    const [e] = run([
      { p: { runsScored: 1, totalRunsGained: 1 }, c: { strikerRuns: 50, strikerBalls: 38, teamRuns: 90 } },
    ]);
    expect(e.kind).toBe('milestone');
    expect(e.en).toContain('FIFTY');
    expect(e.en).toContain('Rahim');
    expect(e.bn).toContain('ফিফটি');
    expect(e.bn).toContain('৫০');
    expect(e.bn).toContain('৩৮');
  });

  it('a fifty brought up with a boundary still leads as the milestone', () => {
    const [e] = run([
      { p: { runsScored: 4, totalRunsGained: 4 }, c: { strikerRuns: 52, strikerBalls: 30, teamRuns: 96 } },
    ]);
    expect(e.kind).toBe('milestone');
    expect(e.en).toContain('FIFTY');
    expect(e.en).toContain('boundary');
  });

  it('hundred crossing', () => {
    const [e] = run([
      { p: { runsScored: 2, totalRunsGained: 2 }, c: { strikerRuns: 101, strikerBalls: 70, teamRuns: 160 } },
    ]);
    expect(e.kind).toBe('milestone');
    expect(e.en).toContain('HUNDRED');
    expect(e.bn).toContain('সেঞ্চুরি');
  });

  it('two same-named batters never merge: 49 by one + 30 by the other is NO fifty', () => {
    const entries = run([
      // First "Rahim" reaches 49 (48 + 1) — no crossing.
      { p: { runsScored: 1, totalRunsGained: 1, striker: 'Rahim' }, c: { strikerRuns: 49, strikerBalls: 30, teamRuns: 80 } },
      // The OTHER "Rahim" is on 30 — name-keyed counting would say 79.
      { p: { runsScored: 1, totalRunsGained: 1, striker: 'Rahim' }, c: { strikerRuns: 30, strikerBalls: 20, teamRuns: 81 } },
    ]);
    expect(entries.some((e) => e.kind === 'milestone')).toBe(false);
  });

  it('team landmark: passing 100', () => {
    const [e] = run([
      { p: { runsScored: 4, totalRunsGained: 4 }, c: { strikerRuns: 20, strikerBalls: 12, teamRuns: 100, teamWickets: 2 } },
    ]);
    expect(e.kind).toBe('milestone');
    expect(e.en).toContain('pass 100');
    expect(e.bn).toContain('১০০');
  });
});

describe('commentary — over-end and innings-end summaries', () => {
  it('over-end line carries score and the crease pair', () => {
    const entries = run([
      {
        p: { runsScored: 1, totalRunsGained: 1 },
        c: {
          overNumber: 16,
          ballInOver: 6,
          isLastBallOfOver: true,
          teamRuns: 137,
          teamWickets: 4,
          strikerRuns: 49,
          strikerBalls: 37,
          nonStrikerName: 'Tamim',
          nonStrikerRuns: 12,
          nonStrikerBalls: 9,
        },
      },
    ]);
    expect(entries).toHaveLength(2);
    const end = entries[1];
    expect(end.kind).toBe('overEnd');
    expect(end.overText).toBe('15.6');
    expect(end.en).toContain('End of over 16');
    expect(end.en).toContain('137/4');
    expect(end.en).toContain('Rahim 49*');
    expect(end.en).toContain('Tamim 12');
    expect(end.bn).toContain('১৩৭/৪');
    expect(end.bn).toContain('ওভার ১৬ শেষ');
  });

  it('innings-end line only when flagged complete', () => {
    const specs: Spec[] = [
      { p: { runsScored: 0 }, c: { teamRuns: 142, teamWickets: 4, overNumber: 20, ballInOver: 6, isLastBallOfOver: true } },
    ];
    const open = run(specs);
    expect(open[open.length - 1].en).not.toContain('Innings complete');
    const closed = run(specs, { inningsComplete: true });
    const last = closed[closed.length - 1];
    expect(last.en).toContain('Innings complete');
    expect(last.en).toContain('142/4');
    expect(last.bn).toContain('ইনিংস শেষ');
    expect(last.bn).toContain('১৪২/৪');
  });
});

describe('commentary — determinism and safety', () => {
  const specs: Spec[] = [
    { p: { runsScored: 0 }, c: { strikerBalls: 1 } },
    { p: { runsScored: 4, totalRunsGained: 4 }, c: { strikerRuns: 4, strikerBalls: 2, teamRuns: 4 } },
    { p: { runsScored: 0 }, c: { strikerBalls: 3, teamRuns: 4 } },
    { p: { runsScored: 1, totalRunsGained: 1 }, c: { strikerRuns: 5, strikerBalls: 4, teamRuns: 5 } },
    { p: { runsScored: 6, totalRunsGained: 6 }, c: { strikerRuns: 11, strikerBalls: 5, teamRuns: 11 } },
  ];

  it('same input → identical output (no Math.random anywhere)', () => {
    expect(run(specs)).toEqual(run(specs));
  });

  it('template variety rotates: repeated dots are not all the same line', () => {
    const dots = run([
      { p: { runsScored: 0 }, c: { overNumber: 1, ballInOver: 1, strikerBalls: 1 } },
      { p: { runsScored: 0 }, c: { overNumber: 1, ballInOver: 2, strikerBalls: 2 } },
      { p: { runsScored: 0 }, c: { overNumber: 2, ballInOver: 1, strikerBalls: 3 } },
      { p: { runsScored: 0 }, c: { overNumber: 3, ballInOver: 4, strikerBalls: 4 } },
    ]);
    expect(new Set(dots.map((d) => d.en)).size).toBeGreaterThan(1);
  });

  it('malformed payloads degrade to a generic line, never throw', () => {
    const entries = buildCommentary(
      [{} as CommentaryBallPayload, { runsScored: undefined } as unknown as CommentaryBallPayload],
      () => {
        throw new Error('provider exploded');
      },
    );
    expect(entries).toHaveLength(2);
    for (const e of entries) {
      expect(e.en.length).toBeGreaterThan(0);
      expect(e.bn).toMatch(BN_SCRIPT);
    }
  });

  it('empty innings → no entries; non-array → no entries', () => {
    const ctx = () => ({}) as CommentaryBallContext;
    expect(buildCommentary([], ctx)).toEqual([]);
    expect(buildCommentary(undefined as unknown as CommentaryBallPayload[], ctx)).toEqual([]);
  });
});
