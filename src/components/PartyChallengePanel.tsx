import { useId, useState } from 'react';
import { Check, Dice5, Sparkles, Vote } from 'lucide-react';
import type { Difficulty } from '../game/engine';
import type { PartyChoice, RoomState } from '../multiplayer/model';
import { partyChoiceKey, samePartyChoice, summarizePartyVotes } from '../multiplayer/party-votes';
import { NOTE_RULES, PARTY_MODIFIERS, modifierName } from './party-catalog';
import './party.css';

export type PartyBallot = PartyChoice;
const SIZES = [5, 6, 7, 8, 9, 10] as const;
const LEVELS: Difficulty[] = ['Easy', 'Medium', 'Hard'];
const notesName = (rule: PartyChoice['notes_rule']) => NOTE_RULES.find(candidate => candidate.id === rule)!.name;
const ballotName = (choice: PartyChoice) => choice.selection === 'mystery' ? 'Mystery round' : `${choice.size} × ${choice.size} · ${choice.difficulty} · ${modifierName(choice.modifier)}`;

export default function PartyChallengePanel({ snapshot, userId, busy, onVote, onApply }: {
  snapshot: RoomState; userId: string; busy: boolean; onVote: (ballot: PartyBallot) => void; onApply: () => void;
}) {
  const id = useId();
  const party = snapshot.party;
  const own = snapshot.players.find(player => player.user_id === userId);
  const submitted = party?.votes.find(vote => vote.user_id === userId);
  const [draft, setDraft] = useState<PartyBallot>(() => submitted ? { ...submitted } : {
    selection: 'choose', size: snapshot.room.size, difficulty: snapshot.room.difficulty, modifier: 'blackout', notes_rule: 'normal',
  });
  if (!party || snapshot.room.status !== 'lobby') return null;
  const canVote = Boolean(own?.active && !own.is_spectator && party.unified);
  const isHost = snapshot.room.host_id === userId;
  const tallies = summarizePartyVotes(party.votes, snapshot.players);
  const voteCount = tallies.reduce((total, tally) => total + tally.names.length, 0);
  const eligibleCount = snapshot.players.filter(player => player.active && !player.is_spectator).length;
  const same = samePartyChoice(submitted, draft);
  const winning: PartyChoice | null = party.selection === 'choose' && party.size && party.difficulty && party.modifier && party.notes_rule
    ? { selection: 'choose', size: party.size, difficulty: party.difficulty, modifier: party.modifier, notes_rule: party.notes_rule } : null;
  const leadingCount = tallies[0]?.names.length ?? 0;
  const tied = tallies.filter(tally => tally.names.length === leadingCount).length > 1;

  return <section className="party-choice-panel" aria-label="Party round voting" aria-busy={busy}>
    <div className="party-choice-heading">
      <div><span className="eyebrow"><Sparkles size={14} /> ONE ROUND. ONE VOTE.</span><h2>Choose the whole challenge.</h2><p>Vote for a complete round or a mystery. The most-voted setup wins; the host’s vote breaks ties.</p></div>
      <span className={'party-prepared ' + (party.prepared ? 'is-prepared' : '')}>{party.prepared ? <Check size={15} /> : <Vote size={15} />}{party.prepared ? 'Round prepared' : 'Choices need applying'}</span>
    </div>
    <form onSubmit={event => { event.preventDefault(); if (canVote && !busy && !same) onVote(draft); }}>
      <fieldset disabled={busy || !canVote}><legend>Your round</legend><div className="party-selection-options">
        {(['choose', 'mystery'] as const).map(selection => <label className="party-selection-option" key={selection}>
          <input type="radio" name={id + '-selection'} value={selection} checked={draft.selection === selection} onChange={() => setDraft(value => ({ ...value, selection }))} />
          <span>{selection === 'mystery' ? <Dice5 size={23} /> : <Vote size={23} />}<strong>{selection === 'mystery' ? 'Mystery' : 'Choose the round'}</strong><small>{selection === 'mystery' ? 'A surprise grid size, difficulty, modifier, and notes rule. Revealed at the countdown.' : 'Pick the grid and every challenge setting in one vote.'}</small></span>
        </label>)}
      </div></fieldset>
      {draft.selection === 'choose' ? <>
        <div className="party-grid-settings">
          <fieldset disabled={busy || !canVote}><legend>Grid size</legend><div className="party-grid-options">{SIZES.map(size => <label className="party-grid-option" key={size}><input type="radio" name={id + '-size'} value={size} checked={draft.size === size} onChange={() => setDraft(value => ({ ...value, size }))} /><span>{size} × {size}</span></label>)}</div></fieldset>
          <fieldset disabled={busy || !canVote}><legend>Difficulty</legend><div className="party-level-options">{LEVELS.map(difficulty => <label className="party-grid-option" key={difficulty}><input type="radio" name={id + '-difficulty'} value={difficulty} checked={draft.difficulty === difficulty} onChange={() => setDraft(value => ({ ...value, difficulty }))} /><span>{difficulty}</span></label>)}</div></fieldset>
        </div>
        <fieldset disabled={busy || !canVote}><legend>Board modifier</legend><div className="party-modifier-options">{PARTY_MODIFIERS.map(modifier => <label className="party-modifier-option" key={modifier.id}><input type="radio" name={id + '-modifier'} value={modifier.id} checked={draft.modifier === modifier.id} onChange={() => setDraft(value => ({ ...value, modifier: modifier.id }))} /><span><b aria-hidden="true">{modifier.icon}</b><strong>{modifier.name}</strong><small>{modifier.description}</small></span></label>)}</div></fieldset>
        <fieldset disabled={busy || !canVote}><legend>Pencil notes</legend><div className="party-note-options">{NOTE_RULES.map(rule => <label className="party-modifier-option" key={rule.id}><input type="radio" name={id + '-notes'} value={rule.id} checked={draft.notes_rule === rule.id} onChange={() => setDraft(value => ({ ...value, notes_rule: rule.id }))} /><span><strong>{rule.name}</strong><small>{rule.description}</small></span></label>)}</div></fieldset>
      </> : <p className="party-mystery-note"><Dice5 size={20} /><span>Anything from 5 × 5 to 10 × 10. The whole setup stays hidden until the shared countdown.</span></p>}
      <div className="party-vote-footer"><button type="submit" className="secondary-button" disabled={busy || !canVote || same}><Vote size={16} />{same ? 'Vote submitted' : submitted ? 'Update round vote' : 'Submit round vote'}</button><p>{!party.unified ? 'Reconnect to load round voting.' : canVote ? 'One vote includes every setting. Changing it clears readiness.' : 'You’re watching this match. You can play in the next one.'}</p></div>
    </form>
    <div className="party-room-votes" aria-labelledby={id + '-room-votes'}>
      <div className="party-room-votes-heading"><h3 id={id + '-room-votes'}>Room votes</h3><span>{voteCount} of {eligibleCount} voted</span></div>
      {tallies.length ? <ul className="party-vote-tallies">{tallies.map(({ choice, names }) => {
        const selected = samePartyChoice(submitted, choice);
        const title = ballotName(choice);
        const winningChoice = choice.selection === 'mystery' ? party.selection === 'mystery' : samePartyChoice(winning, choice);
        return <li key={partyChoiceKey(choice)} className={winningChoice ? 'is-winning' : ''}>
          <div className="party-vote-tally-heading"><strong>{title}</strong><span>{names.length} {names.length === 1 ? 'vote' : 'votes'}</span></div>
          <small>{choice.selection === 'mystery' ? 'Grid and challenge revealed at the countdown' : notesName(choice.notes_rule)}</small><p>{names.join(', ')}</p>
          <div className="party-vote-tally-actions"><span className="party-vote-leading">{winningChoice ? tied ? 'Winning tie' : 'Leading round' : ''}</span>
            {own?.active && !own.is_spectator && <button type="button" className="party-use-modifier" aria-label={`Use ${title}${choice.selection === 'choose' ? ' with ' + notesName(choice.notes_rule) : ''} from ${names.join(', ')} as my vote`} aria-pressed={selected} disabled={busy || !canVote || selected} onClick={() => { const ballot = { ...choice }; setDraft(ballot); onVote(ballot); }}>{selected ? <><Check size={14} />Your vote</> : <><Vote size={14} />Use as my vote</>}</button>}
          </div>
        </li>;
      })}</ul> : <p className="party-votes-empty">No votes yet. Submit a round vote to get things started.</p>}
    </div>
    <div className="party-outcome"><div><span>{voteCount ? 'Winning round' : 'Default round · no votes yet'}</span><strong>{party.selection === 'mystery' ? 'Mystery round' : winning ? ballotName(winning) : 'Choose a round'}</strong><small>{party.selection === 'mystery' ? 'Grid size, difficulty, modifier, and notes revealed at the countdown.' : winning ? notesName(winning.notes_rule) : 'Submit your preferred grid and challenge above.'}</small></div>
      {isHost && <button className="primary-button" disabled={busy || party.prepared || !canVote} onClick={onApply}><Sparkles size={16} />{busy ? 'Preparing…' : 'Apply winning round'}</button>}
    </div>
    {!party.prepared && <p className="party-prepare-note" role="status">The host applies the winning round before everyone readies up.</p>}
  </section>;
}
