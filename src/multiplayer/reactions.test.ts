import assert from 'node:assert/strict';
import test from 'node:test';
import { isReactionKind, parseRoomReactions, REACTIONS, REACTION_COOLDOWN_MS, REACTION_LIFETIME_MS } from './reactions';

const room = '33333333-3333-4333-8333-333333333333', round = '44444444-4444-4444-8444-444444444444';
function feed() {
  return {
    room_id: room, round_id: round, server_now: '2026-12-01T12:00:01.000Z', next_allowed_at: '2026-12-01T12:00:04.000Z',
    reactions: [{
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', client_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      user_id: '11111111-1111-4111-8111-111111111111', nickname: 'Curious Goose',
      target_id: '22222222-2222-4222-8222-222222222222', target_nickname: 'Sleepy Otter', kind: 'snail',
      created_at: '2026-12-01T12:00:00.000Z', expires_at: '2026-12-01T12:00:06.000Z',
    }],
  };
}

test('reaction catalog is a fixed six-item vocabulary with bounded lifetime and cooldown', () => {
  assert.deepEqual(REACTIONS.map(reaction => reaction.kind), ['snail', 'thinking', 'tea', 'goose', 'popcorn', 'hype']);
  assert.equal(REACTION_COOLDOWN_MS, 4000); assert.equal(REACTION_LIFETIME_MS, 6000);
  for (const reaction of REACTIONS) assert.equal(isReactionKind(reaction.kind), true);
  for (const value of ['', 'SNail', 'honk', '__proto__', null, {}, 0]) assert.equal(isReactionKind(value), false);
});

test('scoped live feeds copy only server identities and closed reaction kinds into fresh objects', () => {
  const raw = feed(), parsed = parseRoomReactions(raw, room.toUpperCase(), round.toUpperCase());
  assert.deepEqual(parsed, raw);
  assert.notEqual(parsed.reactions, raw.reactions); assert.notEqual(parsed.reactions[0], raw.reactions[0]);
  raw.reactions[0].nickname = 'Changed later';
  assert.equal(parsed.reactions[0].nickname, 'Curious Goose');
  const empty = { ...feed(), reactions: [], next_allowed_at: null };
  assert.deepEqual(parseRoomReactions(empty, room, round), empty);
});

test('feed boundaries reject different rooms, stale rounds, oversized batches and copied puzzle secrets', () => {
  const other = '55555555-5555-4555-8555-555555555555';
  for (const raw of [
    null, [], { ...feed(), room_id: other }, { ...feed(), round_id: other },
    { ...feed(), solution: [1, 2, 3] }, { ...feed(), reactions: [{ ...feed().reactions[0], values: [1] }] },
    { ...feed(), reactions: Array.from({ length: 13 }, () => feed().reactions[0]) },
  ]) assert.throws(() => parseRoomReactions(raw, room, round), /unexpected data/);
  assert.throws(() => parseRoomReactions(feed(), 'bad-room', round), /unexpected data/);
  assert.throws(() => parseRoomReactions(feed(), room, 'bad-round'), /unexpected data/);
});

test('reaction records reject spoofable text, duplicate events, reused nonces and malformed identities', () => {
  for (const patch of [
    { id: 'bad-id' }, { client_id: null }, { user_id: 'bad-user' }, { target_id: 'bad-target' },
    { target_id: feed().reactions[0].user_id }, { kind: 'free text from broadcast' },
    { nickname: 'x' }, { nickname: '🪿'.repeat(25) }, { nickname: 'Curious\u0007Goose' },
    { nickname: ' Curious Goose ' }, { target_nickname: 'Sleepy\nOtter' },
    { target_nickname: '🪿'.repeat(25) }, { target_nickname: '' },
  ]) assert.throws(() => parseRoomReactions({ ...feed(), reactions: [{ ...feed().reactions[0], ...patch }] }, room, round), /unexpected data/);
  const first = feed().reactions[0];
  for (const duplicate of [first, { ...first, id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }]) {
    assert.throws(() => parseRoomReactions({ ...feed(), reactions: [first, duplicate] }, room, round), /unexpected data/);
  }
});

test('server timestamps bound all visible events and never permit a long or future cooldown', () => {
  for (const patch of [
    { created_at: 'invalid' }, { expires_at: null }, { created_at: '2026-12-01T12:00:02.000Z' },
    { expires_at: '2026-12-01T12:00:01.000Z' }, { expires_at: '2026-12-01T12:00:06.001Z' },
    { expires_at: '2026-12-01T11:59:59.999Z' },
  ]) assert.throws(() => parseRoomReactions({ ...feed(), reactions: [{ ...feed().reactions[0], ...patch }] }, room, round), /unexpected data/);
  for (const patch of [
    { server_now: 'invalid' }, { server_now: 0 }, { server_now: '123' }, { next_allowed_at: 'invalid' },
    { next_allowed_at: '2026-12-01T12:00:05.001Z' }, { next_allowed_at: undefined },
  ]) assert.throws(() => parseRoomReactions({ ...feed(), ...patch }, room, round), /unexpected data/);
});
