import { useId, useState } from 'react';
import { Check, Dice5, Sparkles, Vote } from 'lucide-react';
import type { NoteRule, StructuralModifier } from '../game/engine';
import type { RoomState } from '../multiplayer/model';
import { NOTE_RULES, PARTY_MODIFIERS, modifierName } from './party-catalog';
import './party.css';

export interface PartyBallot { selection: 'mystery' | 'choose'; modifier: StructuralModifier; notes_rule: NoteRule }
export default function PartyChallengePanel({ snapshot, userId, busy, onVote, onApply }: {
  snapshot: RoomState; userId: string; busy: boolean; onVote: (ballot: PartyBallot) => void; onApply: () => void;
}) {
  const id = useId();
  const party = snapshot.party;
  const own = snapshot.players.find(player => player.user_id === userId);
  const submitted = party?.votes.find(vote => vote.user_id === userId);
  const [draft, setDraft] = useState<PartyBallot>(() => submitted ? { selection: submitted.selection, modifier: submitted.modifier, notes_rule: submitted.notes_rule } : { selection: 'choose', modifier: 'blackout', notes_rule: 'normal' });
  if (!party || snapshot.room.status !== 'lobby') return null;
  const canVote = Boolean(own?.active && !own.is_spectator);
  const same = submitted && submitted.selection === draft.selection && submitted.modifier === draft.modifier && submitted.notes_rule === draft.notes_rule;
  const counts = { mystery: party.votes.filter(vote => vote.selection === 'mystery').length, choose: party.votes.filter(vote => vote.selection === 'choose').length };
  return <section className="party-choice-panel" aria-label="Party round voting" aria-busy={busy}>
    <div className="party-choice-heading"><div><span className="eyebrow"><Sparkles size={14} /> A TWIST IN THE GRID</span><h2>What kind of trouble?</h2><p>Majority decides Mystery or Choose, the modifier, and the notes rule. The host’s vote breaks ties.</p></div>
      <span className={'party-prepared ' + (party.prepared ? 'is-prepared' : '')}>{party.prepared ? <Check size={15} /> : <Vote size={15} />}{party.prepared ? 'Round prepared' : 'Choices need applying'}</span></div>
    <form onSubmit={event => { event.preventDefault(); if (canVote && !busy && !same) onVote(draft); }}>
      <fieldset disabled={busy || !canVote}><legend>Choose or surprise?</legend><div className="party-selection-options">
        {(['choose', 'mystery'] as const).map(selection => <label className="party-selection-option" key={selection}><input type="radio" name={id + '-selection'} value={selection} checked={draft.selection === selection} onChange={() => setDraft(value => ({ ...value, selection }))} /><span>{selection === 'mystery' ? <Dice5 size={23} /> : <Vote size={23} />}<strong>{selection === 'mystery' ? 'Mystery' : 'Choose the round'}</strong><small>{selection === 'mystery' ? 'A random challenge revealed at the countdown.' : 'Vote for the puzzle twist below.'}</small><b>{counts[selection]} {counts[selection] === 1 ? 'vote' : 'votes'}</b></span></label>)}
      </div></fieldset>
      {draft.selection === 'choose' && <fieldset disabled={busy || !canVote}><legend>Board modifier</legend><div className="party-modifier-options">{PARTY_MODIFIERS.map(modifier => <label className="party-modifier-option" key={modifier.id}><input type="radio" name={id + '-modifier'} value={modifier.id} checked={draft.modifier === modifier.id} onChange={() => setDraft(value => ({ ...value, modifier: modifier.id }))} /><span><b aria-hidden="true">{modifier.icon}</b><strong>{modifier.name}</strong><small>{modifier.description}</small></span></label>)}</div></fieldset>}
      <fieldset disabled={busy || !canVote}><legend>Pencil notes</legend><div className="party-note-options">{NOTE_RULES.map(rule => <label className="party-modifier-option" key={rule.id}><input type="radio" name={id + '-notes'} value={rule.id} checked={draft.notes_rule === rule.id} onChange={() => setDraft(value => ({ ...value, notes_rule: rule.id }))} /><span><strong>{rule.name}</strong><small>{rule.description}</small></span></label>)}</div></fieldset>
      <div className="party-vote-footer"><button type="submit" className="secondary-button" disabled={busy || !canVote || Boolean(same)}><Vote size={16} />{same ? 'Vote submitted' : submitted ? 'Update challenge vote' : 'Submit challenge vote'}</button><p>{canVote ? 'Changing a vote clears readiness. Everyone sees the same challenge.' : 'You’re watching this match. You can play in the next one.'}</p></div>
    </form>
    <div className="party-outcome"><div><span>Round choice</span><strong>{party.selection === 'mystery' ? 'Mystery challenge' : modifierName(party.modifier)}</strong><small>{party.selection === 'mystery' ? 'The rule is revealed when the shared countdown starts.' : NOTE_RULES.find(rule => rule.id === party.notes_rule)?.name ?? 'Normal notes'}</small></div>
      {snapshot.room.host_id === userId && <button className="primary-button" disabled={busy || party.prepared || !canVote} onClick={onApply}><Sparkles size={16} />{busy ? 'Preparing…' : 'Apply round choice'}</button>}
    </div>
    {!party.prepared && <p className="party-prepare-note" role="status">The host applies the round choice before everyone readies up.</p>}
  </section>;
}
