import type { PartyChoice, PartyVote, RoomPlayer } from './model';

export interface PartyVoteTally {
  choice: PartyChoice;
  names: string[];
}

export function partyChoiceKey(choice: PartyChoice) {
  return choice.selection === 'mystery' ? 'mystery' : `${choice.size}:${choice.difficulty}:${choice.modifier}:${choice.notes_rule}`;
}

export function samePartyChoice(left: PartyChoice | null | undefined, right: PartyChoice | null | undefined) {
  return Boolean(left && right && partyChoiceKey(left) === partyChoiceKey(right));
}

/** A vote supports one complete setup. All Mystery ballots support the same surprise choice. */
export function summarizePartyVotes(votes: PartyVote[], players: Pick<RoomPlayer, 'user_id' | 'nickname' | 'active' | 'is_spectator'>[]) {
  const eligible = new Map(players.filter(player => player.active && !player.is_spectator).map(player => [player.user_id, player]));
  const tallies = new Map<string, PartyVoteTally>();
  for (const vote of votes) {
    const player = eligible.get(vote.user_id);
    if (!player) continue;
    const choice: PartyChoice = vote.selection === 'mystery'
      ? { selection: 'mystery', size: 6, difficulty: 'Medium', modifier: 'blackout', notes_rule: 'normal' }
      : { selection: 'choose', size: vote.size, difficulty: vote.difficulty, modifier: vote.modifier, notes_rule: vote.notes_rule };
    const key = partyChoiceKey(choice);
    const tally = tallies.get(key);
    if (tally) tally.names.push(player.nickname);
    else tallies.set(key, { choice, names: [player.nickname] });
  }
  return [...tallies.values()].sort((a, b) => b.names.length - a.names.length);
}
