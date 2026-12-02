import assert from 'node:assert/strict';
import test from 'node:test';
import { samePartyChoice, summarizePartyVotes } from './party-votes';
import type { PartyVote } from './model';

const player = (user_id: string, active = true, is_spectator = false) => ({ user_id, nickname: `Player ${user_id}`, active, is_spectator });
const vote = (user_id: string, overrides: Partial<PartyVote> = {}): PartyVote => ({ user_id, selection: 'choose', size: 6, difficulty: 'Medium', modifier: 'blackout', notes_rule: 'normal', ...overrides });

test('room modifier results group matching ballots and show the voters', () => {
  const results = summarizePartyVotes([vote('a', { modifier: 'sums' }), vote('b'), vote('c')], [player('a'), player('b'), player('c')]);
  assert.deepEqual(results.map(result => [result.choice.modifier, result.names]), [['blackout', ['Player b', 'Player c']], ['sums', ['Player a']]]);
});

test('modifier results exclude spectators, inactive players, and removed players', () => {
  const results = summarizePartyVotes(['a', 'b', 'c', 'd'].map(userId => vote(userId)), [player('a'), player('b', false), player('c', true, true)]);
  assert.deepEqual(results[0].names, ['Player a']);
});

test('Mystery votes combine regardless of unused grid or challenge preferences', () => {
  const results = summarizePartyVotes([vote('a', { selection: 'mystery', size: 10, difficulty: 'Hard', modifier: 'sums', notes_rule: 'none' }), vote('b', { selection: 'mystery' }), vote('c', { notes_rule: 'none' })], [player('a'), player('b'), player('c')]);
  assert.equal(results.length, 2);
  assert.deepEqual(results[0].names, ['Player a', 'Player b']);
  assert.equal(results[0].choice.selection, 'mystery');
  assert.equal(results[1].choice.notes_rule, 'none');
});

test('complete round votes distinguish size, difficulty, modifier, and notes', () => {
  const ballots = [vote('a'), vote('b', { size: 9 }), vote('c', { difficulty: 'Hard' }), vote('d', { modifier: 'sums' }), vote('e', { notes_rule: 'single' })];
  const results = summarizePartyVotes(ballots, ballots.map(ballot => player(ballot.user_id)));
  assert.equal(results.length, 5);
  assert.ok(results.every(result => result.names.length === 1));
  assert.equal(samePartyChoice(ballots[0], ballots[1]), false);
  assert.equal(samePartyChoice(ballots[0], { ...ballots[0] }), true);
  assert.equal(samePartyChoice(vote('a', { selection: 'mystery' }), vote('b', { selection: 'mystery', size: 10, notes_rule: 'none' })), true);
});
