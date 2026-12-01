import { REACTION_LIFETIME_MS, type RoomReaction, type RoomReactionsState } from './reactions';

export interface VisibleReaction {
  reaction: RoomReaction;
  expiresAt: number;
}

/** Polls can discover a reaction once; they cannot restart its animation or lifetime. */
export function mergeReactionDisplay(
  current: readonly VisibleReaction[],
  feed: RoomReactionsState,
  seen: Set<string>,
  localNow: number,
  requestedAt = localNow,
): VisibleReaction[] {
  const next = current.filter(item => item.expiresAt > localNow);
  const serverNow = Date.parse(feed.server_now);
  for (const reaction of feed.reactions) {
    if (seen.has(reaction.id)) continue;
    seen.add(reaction.id);
    // Use server-relative time, conservatively accounting for a delayed response.
    const remaining = Math.min(REACTION_LIFETIME_MS, Date.parse(reaction.expires_at) - serverNow);
    const expiresAt = Math.min(localNow, requestedAt) + remaining;
    if (expiresAt > localNow) next.push({ reaction, expiresAt });
  }
  while (seen.size > 256) seen.delete(seen.values().next().value!);
  return next.sort((a, b) => Date.parse(a.reaction.created_at) - Date.parse(b.reaction.created_at)
    || a.reaction.id.localeCompare(b.reaction.id)).slice(-2);
}
