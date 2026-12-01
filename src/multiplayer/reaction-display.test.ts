import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeReactionDisplay } from './reaction-display';
import type { RoomReaction, RoomReactionsState } from './reactions';

const origin = Date.UTC(2026, 11, 1, 9);
function reaction(id: string, created = origin): RoomReaction {
  return { id, client_id: id, user_id: 'sender', nickname: 'Curious Goose', target_id: 'target',
    target_nickname: 'Sleepy Otter', kind: 'snail', created_at: new Date(created).toISOString(),
    expires_at: new Date(created + 6000).toISOString() };
}
function feed(reactions: RoomReaction[], serverNow = origin): RoomReactionsState {
  return { room_id: 'room', round_id: 'round', server_now: new Date(serverNow).toISOString(),
    next_allowed_at: null, reactions };
}

test('reaction lifetime follows server time despite local clock skew and slow responses', () => {
  const shown = mergeReactionDisplay([], feed([reaction('first')], origin + 2000), new Set(), 1000, 900);
  assert.equal(shown[0].expiresAt, 4900);
  const delayed = mergeReactionDisplay([], feed([reaction('late')]), new Set(), 8000, 1000);
  assert.deepEqual(delayed, []);
});

test('polling and reconnecting never extend or replay an already seen reaction', () => {
  const seen = new Set<string>();
  const first = mergeReactionDisplay([], feed([reaction('once')]), seen, 1000);
  const repeated = mergeReactionDisplay(first, feed([reaction('once')], origin + 1000), seen, 2000);
  assert.equal(repeated[0].expiresAt, 7000);
  assert.deepEqual(mergeReactionDisplay(repeated, feed([reaction('once')], origin + 5000), seen, 7000), []);
  assert.deepEqual(mergeReactionDisplay([], feed([reaction('once')], origin + 5000), seen, 7100), []);
});

test('a busy room shows only its two newest reactions and keeps bounded replay memory', () => {
  const seen = new Set(Array.from({ length: 256 }, (_, i) => `old-${i}`));
  const shown = mergeReactionDisplay([], feed([reaction('third', origin + 2), reaction('first'), reaction('second', origin + 1)], origin + 3), seen, 1000);
  assert.deepEqual(shown.map(item => item.reaction.id), ['second', 'third']);
  assert.equal(seen.size, 256);
  assert.ok(seen.has('first'));
  assert.ok(!seen.has('old-0'));
});
