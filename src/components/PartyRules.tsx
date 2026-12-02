import type { Puzzle } from '../game/engine';
import { modifierName, NOTE_RULES, PARTY_MODIFIERS } from './party-catalog';
import './party.css';

type RulesPuzzle = Omit<Puzzle, 'solution'>;
const coordinate = (puzzle: RulesPuzzle, cell: number) => 'r' + (Math.floor(cell / puzzle.size) + 1) + 'c' + (cell % puzzle.size + 1);

export function cellRuleMarks(puzzle: RulesPuzzle, index: number): { text: string; label: string }[] {
  const marks: { text: string; label: string }[] = [];
  for (const rule of puzzle.constraints?.parity ?? []) if (rule.cell === index) marks.push({ text: rule.parity === 'odd' ? 'O' : 'E', label: rule.parity + ' numbers only' });
  (puzzle.constraints?.links ?? []).forEach((link, position) => {
    if (!link.cells.includes(index)) return;
    const prefix = link.kind === 'equal' ? 'T' : link.kind === 'consecutive' ? 'C' : 'S';
    marks.push({ text: prefix + (position + 1), label: prefix + (position + 1) + (link.kind === 'equal' ? ', matching twins' : link.kind === 'consecutive' ? ', numbers differ by one' : ', pair adds to ' + link.total) });
  });
  for (const rule of puzzle.constraints?.forbidden ?? []) if (rule.cell === index) marks.push({ text: '≠' + rule.value, label: 'cannot contain ' + rule.value });
  (puzzle.constraints?.paths ?? []).forEach((path, position) => {
    const step = path.indexOf(index);
    if (step >= 0) marks.push({ text: 'P' + (position + 1) + '·' + (step + 1), label: 'rising path ' + (position + 1) + ', step ' + (step + 1) });
  });
  return marks;
}

export function CellRuleMarks({ puzzle, index }: { puzzle: RulesPuzzle; index: number }) {
  const marks = cellRuleMarks(puzzle, index);
  return marks.length ? <span className="party-cell-marks" aria-hidden="true">{marks.slice(0, 2).map(mark => <span key={mark.text}>{mark.text}</span>)}</span> : null;
}

export function cellRuleLabel(puzzle: RulesPuzzle, index: number) {
  const marks = cellRuleMarks(puzzle, index);
  return marks.length ? ' ' + marks.map(mark => mark.label).join('; ') + '.' : '';
}

export function PartyPaths({ puzzle }: { puzzle: RulesPuzzle }) {
  if (!puzzle.constraints?.paths?.length) return null;
  const x = (cell: number) => cell % puzzle.size * 100 + 50;
  const y = (cell: number) => Math.floor(cell / puzzle.size) * 100 + 50;
  return <svg className="party-path-overlay" viewBox={'0 0 ' + puzzle.size * 100 + ' ' + puzzle.size * 100} preserveAspectRatio="none" aria-hidden="true" focusable="false">
    {puzzle.constraints.paths.map((path, index) => <g key={index}>
      <polyline points={path.map(cell => x(cell) + ',' + y(cell)).join(' ')} />
      <circle cx={x(path[0])} cy={y(path[0])} r="15" />
    </g>)}
  </svg>;
}

export default function PartyRules({ puzzle }: { puzzle: RulesPuzzle }) {
  if (!puzzle.partyModifier && !puzzle.blocked && !puzzle.constraints && (!puzzle.notesRule || puzzle.notesRule === 'normal')) return null;
  const modifier = PARTY_MODIFIERS.find(item => item.id === puzzle.partyModifier);
  const notes = NOTE_RULES.find(item => item.id === (puzzle.notesRule ?? 'normal'))!;
  return <section className="party-rules-key" aria-label="This round’s rules">
    <div><span className="party-rules-icon" aria-hidden="true">{modifier?.icon ?? '▦'}</span><h3>{modifierName(puzzle.partyModifier ?? 'standard')}</h3><span className="party-notes-badge">{notes.name}</span></div>
    {modifier && <p>{modifier.description} {puzzle.notesRule && puzzle.notesRule !== 'normal' ? notes.description : ''}</p>}
    {puzzle.constraints?.links?.length ? <ul>{puzzle.constraints.links.map((link, index) => <li key={index}><strong>{(link.kind === 'equal' ? 'T' : link.kind === 'consecutive' ? 'C' : 'S') + (index + 1)}</strong><span>{coordinate(puzzle, link.cells[0])} {link.kind === 'equal' ? '=' : link.kind === 'consecutive' ? '↔' : '+'} {coordinate(puzzle, link.cells[1])}{link.kind === 'sum' ? ' = ' + link.total : link.kind === 'consecutive' ? ' · one apart' : ''}</span></li>)}</ul> : null}
    {puzzle.constraints?.paths?.length ? <ul>{puzzle.constraints.paths.map((path, index) => <li key={index}><strong>{'P' + (index + 1)}</strong><span>{path.map(cell => coordinate(puzzle, cell)).join(' → ')} · increasing</span></li>)}</ul> : null}
  </section>;
}
