import { Crown, Dice5, Flag, Trophy } from 'lucide-react';
import type { MatchState, RoomState } from '../multiplayer/model';
import './party.css';

export type MatchMode = 'quick' | 'classic' | 'party';
export function MatchSetup({ mode, rounds, doubleFinale, disabled, onMode, onRounds, onDoubleFinale }: {
  mode: MatchMode; rounds: 3 | 5; doubleFinale: boolean; disabled: boolean;
  onMode: (mode: MatchMode) => void; onRounds: (rounds: 3 | 5) => void; onDoubleFinale: (value: boolean) => void;
}) {
  return <div className="match-setup">
    <fieldset disabled={disabled}><legend>Competition format</legend><div className="match-format-options">
      {([
        { id: 'quick', name: 'Quick race', description: 'One grid at a time.', Icon: Flag },
        { id: 'classic', name: 'Classic match', description: 'A series. A scoreboard. A winner.', Icon: Trophy },
        { id: 'party', name: 'Party match', description: 'Shared challenges and surprise rounds.', Icon: Dice5 },
      ] as const).map(option => <label className="match-format-option" key={option.id}>
        <input type="radio" name="match-format" value={option.id} checked={mode === option.id} onChange={() => onMode(option.id)} />
        <span><option.Icon size={19} /><strong>{option.name}</strong><small>{option.description}</small></span>
      </label>)}
    </div></fieldset>
    {mode !== 'quick' && <><fieldset disabled={disabled}><legend>Match length</legend><div className="match-length-options">{([3, 5] as const).map(count => <label className="generation-choice" key={count}><input type="radio" name="match-rounds" value={count} checked={rounds === count} onChange={() => onRounds(count)} /><span>{count} rounds</span></label>)}</div></fieldset>
      <p className="match-scoring-note">Finishes earn 5 / 3 / 2 / 1 points. Give up: 0. Highest total wins.</p>
      {mode === 'party' && <label className="match-finale-option"><input type="checkbox" checked={doubleFinale} disabled={disabled} onChange={event => onDoubleFinale(event.target.checked)} /><span>Double-points finale<small>A last-round chance to catch the leader.</small></span></label>}
    </>}
  </div>;
}

export function MatchScoreboard({ match, userId }: { match: MatchState | null | undefined; userId: string }) {
  if (!match) return null;
  const winners = match.status === 'finished' ? match.standings.filter(player => player.rank === 1 && player.points > 0) : [];
  const winnerNames = winners.map(player => player.nickname).join(' & ');
  const lastRound = match.round_number === match.total_rounds;
  return <section className={'match-scoreboard' + (match.status === 'finished' ? ' is-finished' : '')} aria-label="Match standings">
    <div className="match-scoreboard-heading"><div><span className="eyebrow">{match.mode === 'party' ? 'PARTY MATCH' : 'CLASSIC MATCH'} · {match.total_rounds} ROUNDS</span>
      <h2>{match.status === 'finished' ? winnerNames ? winnerNames + (winners.length > 1 ? ' share the crown.' : ' takes the crown.') : 'No finishes this match.' : lastRound ? 'The final round.' : 'A little rivalry.'}</h2>
      <p>{match.status === 'finished' ? 'Final standings. Keep the room and play a rematch.' : 'Round ' + match.round_number + ' of ' + match.total_rounds + (lastRound && match.double_finale ? ' · Double points' : '')}</p>
    </div><span className="match-trophy"><Trophy size={27} /></span></div>
    <ol className="match-standing-list">{match.standings.map(player => <li key={player.user_id} className={player.user_id === userId ? 'is-you' : ''}>
      <span className="match-place">{player.rank === 1 && player.points > 0 ? <Crown size={16} /> : player.rank}</span>
      <strong>{player.nickname}{player.user_id === userId && <small>you</small>}</strong><span>{player.wins} {player.wins === 1 ? 'win' : 'wins'}</span><b>{player.points}<small>pts</small></b>
    </li>)}</ol>
    {!match.standings.length && <p className="match-scoring-note">The scoreboard fills when the match begins.</p>}
    <div className="match-round-track" aria-label={match.completed_rounds + ' rounds completed'}>{Array.from({ length: match.total_rounds }, (_, index) => <span key={index} className={index < match.completed_rounds ? 'is-complete' : ''}>R{index + 1}{match.double_finale && index === match.total_rounds - 1 ? ' ×2' : ''}</span>)}</div>
    <p className="match-scoring-note">First: 5 · Second: 3 · Third: 2 · Other finishes: 1 · Give up: 0{match.mode === 'classic' && match.status !== 'setup' ? ' · New arrivals spectate until the next match.' : ''}</p>
  </section>;
}

export function matchFinished(snapshot: RoomState) { return snapshot.match?.status === 'finished'; }
