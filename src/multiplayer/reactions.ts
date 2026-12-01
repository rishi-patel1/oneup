import { isUuid, normalizeNickname, RoomDataError } from './model';

export const REACTION_COOLDOWN_MS = 4000;
export const REACTION_LIFETIME_MS = 6000;
export const REACTIONS = [
  { kind: 'snail', emoji: '🐌', label: 'Any day now…' },
  { kind: 'thinking', emoji: '🧠', label: 'Big brain loading…' },
  { kind: 'tea', emoji: '☕', label: 'Tea break?' },
  { kind: 'goose', emoji: '🪿', label: 'Honk! Honk!' },
  { kind: 'popcorn', emoji: '🍿', label: 'Plot thickens…' },
  { kind: 'hype', emoji: '🔥', label: 'You’ve got this!' },
] as const;

export type ReactionKind = typeof REACTIONS[number]['kind'];
export interface RoomReaction {
  id: string;
  client_id: string;
  user_id: string;
  nickname: string;
  target_id: string;
  target_nickname: string;
  kind: ReactionKind;
  created_at: string;
  expires_at: string;
}
export interface RoomReactionsState {
  room_id: string;
  round_id: string;
  server_now: string;
  next_allowed_at: string | null;
  reactions: RoomReaction[];
}

export function isReactionKind(value: unknown): value is ReactionKind {
  return REACTIONS.some(reaction => reaction.kind === value);
}

function ensure(condition: unknown): asserts condition {
  if (!condition) throw new RoomDataError();
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function date(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 50 && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));
}
function nickname(value: unknown): string {
  ensure(typeof value === 'string');
  try { ensure(normalizeNickname(value) === value); } catch { throw new RoomDataError(); }
  return value;
}

/** Broadcasts only request a refresh; all displayed identities come from this scoped RPC feed. */
export function parseRoomReactions(raw: unknown, expectedRoomId: string, expectedRoundId: string): RoomReactionsState {
  ensure(record(raw) && isUuid(expectedRoomId) && isUuid(expectedRoundId));
  ensure(Object.keys(raw).every(key => ['room_id', 'round_id', 'server_now', 'next_allowed_at', 'reactions'].includes(key)));
  ensure(isUuid(raw.room_id) && raw.room_id.toLowerCase() === expectedRoomId.toLowerCase());
  ensure(isUuid(raw.round_id) && raw.round_id.toLowerCase() === expectedRoundId.toLowerCase());
  ensure(date(raw.server_now));
  const serverNow = Date.parse(raw.server_now);
  ensure(raw.next_allowed_at === null || (date(raw.next_allowed_at) && Date.parse(raw.next_allowed_at) <= serverNow + REACTION_COOLDOWN_MS));
  ensure(Array.isArray(raw.reactions) && raw.reactions.length <= 12);
  const ids = new Set<string>(), nonces = new Set<string>();
  const reactions = raw.reactions.map(candidate => {
    ensure(record(candidate) && Object.keys(candidate).every(key => ['id', 'client_id', 'user_id', 'nickname', 'target_id', 'target_nickname', 'kind', 'created_at', 'expires_at'].includes(key)));
    ensure(isUuid(candidate.id) && isUuid(candidate.client_id) && isUuid(candidate.user_id) && isUuid(candidate.target_id));
    const id = candidate.id.toLowerCase(), clientId = candidate.client_id.toLowerCase();
    const userId = candidate.user_id.toLowerCase(), targetId = candidate.target_id.toLowerCase();
    ensure(userId !== targetId && !ids.has(id) && !nonces.has(`${userId}:${clientId}`));
    ensure(isReactionKind(candidate.kind) && date(candidate.created_at) && date(candidate.expires_at));
    const created = Date.parse(candidate.created_at), expires = Date.parse(candidate.expires_at);
    ensure(created <= serverNow && serverNow < expires && expires > created && expires - created <= REACTION_LIFETIME_MS);
    ids.add(id); nonces.add(`${userId}:${clientId}`);
    return {
      id, client_id: clientId, user_id: userId, nickname: nickname(candidate.nickname), target_id: targetId,
      target_nickname: nickname(candidate.target_nickname), kind: candidate.kind,
      created_at: candidate.created_at, expires_at: candidate.expires_at,
    };
  });
  return { room_id: raw.room_id.toLowerCase(), round_id: raw.round_id.toLowerCase(), server_now: raw.server_now, next_allowed_at: raw.next_allowed_at as string | null, reactions };
}
