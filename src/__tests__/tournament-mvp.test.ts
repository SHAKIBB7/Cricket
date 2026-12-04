/**
 * Phase 3.3 — MVP / Player-of-the-Tournament aggregation.
 *
 * MvpEngine counts Man-of-the-Match awards over the SAME match
 * set as the cap leaderboards (NetRunRateEngine's selection),
 * keyed playerId-first so same-named players stay separate
 * (the Phase-1 payoff), with legacy name-only awards aggregated
 * by name.
 */
import { describe, it, expect } from 'vitest';
import { MvpEngine } from '@/domain/tournament/MvpEngine';
import type { MatchScorecard } from '@/domain/cricket/types';

let seq = 0;

function stats(partial: Record<string, unknown>): Record<string, unknown> {
 return {
 runs: 0,
 balls: 0,
 fours: 0,
 sixes: 0,
 wickets: 0,
 bowlingRuns: 0,
 ballsBowled: 0,
 points: 0,
 ...partial,
 };
}

function match(partial: Record<string, unknown>): MatchScorecard {
 seq += 1;
 return {
 id: `m-${seq}`,
 teamA: 'Alpha',
 teamB: 'Bravo',
 status: 'COMPLETED',
 createdAt: `2026-11-10T10:${String(seq).padStart(2, '0')}:00.000Z`,
 advancedSettings: { tournamentId: 'T1' },
 ...partial,
 } as unknown as MatchScorecard;
}

describe('MvpEngine.generateMvpTable', () => {
 it('ranks a two-time winner first and sums the supporting runs/wickets', () => {
 const matches = [
 match({
 mom: 'Rahim',
 momStats: stats({ playerId: 'pl_rahim', name: 'Rahim', team: 'Alpha', runs: 54, wickets: 1, finalScore: 62 }),
 }),
 match({
 mom: 'Karim',
 momStats: stats({ playerId: 'pl_karim', name: 'Karim', team: 'Bravo', runs: 71, wickets: 0, finalScore: 70 }),
 }),
 match({
 mom: 'Rahim',
 momStats: stats({ playerId: 'pl_rahim', name: 'Rahim', team: 'Alpha', runs: 33, wickets: 3, finalScore: 74 }),
 }),
 ];

 const table = MvpEngine.generateMvpTable('T1', matches);
 expect(table).toHaveLength(2);

 const [first, second] = table;
 expect(first.name).toBe('Rahim');
 expect(first.playerId).toBe('pl_rahim');
 expect(first.team).toBe('Alpha');
 expect(first.awards).toBe(2);
 expect(first.matchIds).toEqual([matches[0].id, matches[2].id]);
 expect(first.totalRuns).toBe(87);
 expect(first.totalWickets).toBe(4);
 expect(first.totalImpact).toBe(136);

 expect(second.name).toBe('Karim');
 expect(second.awards).toBe(1);
 });

 it('keeps two players with the SAME NAME but different playerIds separate', () => {
 const matches = [
 match({
 mom: 'Rahim',
 momStats: stats({ playerId: 'pl_rahim_alpha', name: 'Rahim', team: 'Alpha', runs: 40, finalScore: 50 }),
 }),
 match({
 mom: 'Rahim',
 momStats: stats({ playerId: 'pl_rahim_bravo', name: 'Rahim', team: 'Bravo', runs: 65, finalScore: 66 }),
 }),
 ];

 const table = MvpEngine.generateMvpTable('T1', matches);
 expect(table).toHaveLength(2);
 expect(table.map((e) => e.playerId).sort()).toEqual(['pl_rahim_alpha', 'pl_rahim_bravo']);
 expect(table.every((e) => e.awards === 1)).toBe(true);
 // Impact tiebreak puts the Bravo Rahim (66) above the Alpha Rahim (50).
 expect(table[0].playerId).toBe('pl_rahim_bravo');
 expect(table[0].totalRuns).toBe(65);
 expect(table[1].totalRuns).toBe(40);
 });

 it('aggregates legacy name-only awards (mom string, no momStats) by name', () => {
 const matches = [
 match({ mom: 'Sakib' }),
 match({ mom: 'Tamim' }),
 match({ mom: 'Sakib' }),
 ];

 const table = MvpEngine.generateMvpTable('T1', matches);
 expect(table).toHaveLength(2);
 expect(table[0].name).toBe('Sakib');
 expect(table[0].playerId).toBeNull();
 expect(table[0].awards).toBe(2);
 expect(table[0].matchIds).toEqual([matches[0].id, matches[2].id]);
 // No momStats anywhere: supporting totals stay zero.
 expect(table[0].totalRuns).toBe(0);
 expect(table[0].totalWickets).toBe(0);
 expect(table[0].totalImpact).toBe(0);
 });

 it('uses momStats.points as the impact tiebreak when finalScore is absent', () => {
 const matches = [
 match({ mom: 'Low', momStats: stats({ name: 'Low', points: 41 }) }),
 match({ mom: 'High', momStats: stats({ name: 'High', points: 88 }) }),
 ];
 const table = MvpEngine.generateMvpTable('T1', matches);
 expect(table.map((e) => e.name)).toEqual(['High', 'Low']);
 expect(table[0].totalImpact).toBe(88);
 });

 it('breaks a full tie (awards + impact) alphabetically for determinism', () => {
 const matches = [
 match({ mom: 'Zahid', momStats: stats({ name: 'Zahid', finalScore: 50 }) }),
 match({ mom: 'Arif', momStats: stats({ name: 'Arif', finalScore: 50 }) }),
 ];
 expect(MvpEngine.generateMvpTable('T1', matches).map((e) => e.name)).toEqual(['Arif', 'Zahid']);
 // Input order does not change the outcome.
 expect(MvpEngine.generateMvpTable('T1', [...matches].reverse()).map((e) => e.name)).toEqual(['Arif', 'Zahid']);
 });

 it('ignores matches without an award and matches outside the tournament set', () => {
 const matches = [
 match({}), // completed, no MoM recorded
 match({ mom: 'Other', advancedSettings: { tournamentId: 'T2' } }),
 match({
 mom: 'SuperOverWinner',
 advancedSettings: { tournamentId: 'T1', isSuperOver: true },
 }),
 match({ mom: 'RainWinner', status: 'ABANDONED' }),
 match({ mom: 'NoResultWinner', resultType: 'NO_RESULT' }),
 match({ mom: 'Real', momStats: stats({ name: 'Real', finalScore: 55 }) }),
 ];

 const table = MvpEngine.generateMvpTable('T1', matches);
 expect(table).toHaveLength(1);
 expect(table[0].name).toBe('Real');
 });

 it('returns an empty table for an empty match set', () => {
 expect(MvpEngine.generateMvpTable('T1', [])).toEqual([]);
 });

 it('keeps the majority team when a player wins for two teams, latest on a tie', () => {
 const majority = [
 match({ mom: 'Nomad', momStats: stats({ playerId: 'pl_nomad', name: 'Nomad', team: 'Alpha' }) }),
 match({ mom: 'Nomad', momStats: stats({ playerId: 'pl_nomad', name: 'Nomad', team: 'Bravo' }) }),
 match({ mom: 'Nomad', momStats: stats({ playerId: 'pl_nomad', name: 'Nomad', team: 'Alpha' }) }),
 ];
 const [nomad] = MvpEngine.generateMvpTable('T1', majority);
 expect(nomad.awards).toBe(3);
 expect(nomad.team).toBe('Alpha');

 // One award each: the most recent match's team (Bravo, created later) wins.
 const tied = [
 match({ mom: 'Nomad', momStats: stats({ playerId: 'pl_nomad', name: 'Nomad', team: 'Alpha' }) }),
 match({ mom: 'Nomad', momStats: stats({ playerId: 'pl_nomad', name: 'Nomad', team: 'Bravo' }) }),
 ];
 expect(MvpEngine.generateMvpTable('T1', tied)[0].team).toBe('Bravo');
 });

 it('derives the team from the squad when momStats carries none', () => {
 const matches = [
 match({
 mom: 'Sakib',
 teamASquad: [{ id: 'pl_other', name: 'Other' }],
 teamBSquad: [{ id: 'pl_sakib', name: 'Sakib' }],
 }),
 ];
 const table = MvpEngine.generateMvpTable('T1', matches);
 expect(table).toHaveLength(1);
 expect(table[0].team).toBe('Bravo');
 });

 it('derives the team from the innings card when there are no squads', () => {
 const matches = [
 match({
 mom: 'Bowler Bob',
 firstInnings: {
 team: 'Alpha',
 bowlingTeam: 'Bravo',
 players: [{ name: 'Alpha Bat', runs: 10, balls: 5 }],
 bowlers: [{ name: 'Bowler Bob', ballsBowled: 24, runs: 20, wickets: 4 }],
 },
 }),
 ];
 const table = MvpEngine.generateMvpTable('T1', matches);
 expect(table).toHaveLength(1);
 expect(table[0].team).toBe('Bravo');
 });
});
