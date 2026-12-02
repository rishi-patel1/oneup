import assert from 'node:assert/strict';
import test from 'node:test';
import { getCandidates, getConflicts, getSegments, isBoardFilled, isSolved, readPuzzleRules, STRUCTURAL_MODIFIERS, verifyPuzzle, type Puzzle } from './engine';
import { generatePartyPuzzle } from './party-generator';
import { createSession, restoreSession, serializeSession, sessionReducer } from './session';
import { nextEditableCell } from './board-navigation';

/** Independent finite-domain oracle: direct trial values and missing-number checks.
 * It does not call production segment, candidate, conflict, or solver helpers. */
function oracle(puzzle: Puzzle): { count: number; nodes: number } {
  const n = puzzle.size, total = n * n, blocked = puzzle.blocked ?? Array<boolean>(total).fill(false);
  const runs: number[][] = [];
  for (const vertical of [false, true]) for (let line = 0; line < n; line++) {
    let cells: number[] = [];
    for (let at = 0; at <= n; at++) {
      const cell = vertical ? at * n + line : line * n + at;
      if (at === n || blocked[cell]) { if (cells.length) runs.push(cells); cells = []; continue; }
      cells.push(cell);
      if ((vertical ? puzzle.bottomWalls : puzzle.rightWalls)[cell]) { runs.push(cells); cells = []; }
    }
  }
  const groups = Array.from({ length: total }, (_, cell) => runs.filter(run => run.includes(cell)));
  const limits = groups.map((gs, i) => blocked[i] ? 0 : Math.min(...gs.map(g => g.length)));
  const rules = puzzle.constraints ?? {};
  let count = 0, nodes = 0;
  const legal = (board: number[], cell: number, value: number) => {
    if (value < 1 || value > limits[cell] || groups[cell].some(g => g.some(other => other !== cell && board[other] === value))) return false;
    if (rules.parity?.some(r => r.cell === cell && value % 2 !== (r.parity === 'odd' ? 1 : 0)) || rules.forbidden?.some(r => r.cell === cell && value === r.value)) return false;
    for (const r of rules.links ?? []) if (r.cells.includes(cell)) {
      const other = r.cells[0] === cell ? r.cells[1] : r.cells[0], otherValue = board[other];
      const fits = (v: number) => r.kind === 'equal' ? value === v : r.kind === 'consecutive' ? Math.abs(value - v) === 1 : value + v === r.total;
      if (otherValue ? !fits(otherValue) : !Array.from({ length: limits[other] }, (_, i) => i + 1).some(fits)) return false;
    }
    for (const path of rules.paths ?? []) {
      const position = path.indexOf(cell);
      if (position < 0) continue;
      if (value <= position) return false;
      for (let j = 0; j < path.length; j++) {
        if (j > position && value + j - position > limits[path[j]]) return false;
        if (!board[path[j]] || j === position) continue;
        if (j < position ? value - board[path[j]] < position - j : board[path[j]] - value < j - position) return false;
      }
    }
    return true;
  };
  const visit = (board: number[]) => {
    if (count >= 2) return;
    if (++nodes > 40000) throw new Error('Independent oracle budget exhausted.');
    let choices = new Map<number, number[]>();
    while (true) {
      choices = new Map();
      let forced = false;
      for (let cell = 0; cell < total; cell++) {
        if (blocked[cell]) { if (board[cell]) return; continue; }
        if (board[cell]) { if (!legal(board, cell, board[cell])) return; continue; }
        const available = Array.from({ length: limits[cell] }, (_, i) => i + 1).filter(value => legal(board, cell, value));
        if (!available.length) return;
        if (available.length === 1) { board[cell] = available[0]; forced = true; }
        else choices.set(cell, available);
      }
      if (forced) continue;
      outer: for (const run of runs) for (let value = 1; value <= run.length; value++) {
        if (run.some(cell => board[cell] === value)) continue;
        const cells = run.filter(cell => choices.get(cell)?.includes(value));
        if (!cells.length) return;
        if (cells.length === 1) { board[cells[0]] = value; forced = true; break outer; }
      }
      if (!forced) break;
    }
    if (!choices.size) { count++; return; }
    const [cell, values] = [...choices].sort((a, b) => a[1].length - b[1].length)[0];
    for (const value of values) { const next = [...board]; next[cell] = value; visit(next); if (count >= 2) return; }
  };
  visit([...puzzle.givens]);
  return { count, nodes };
}

test('every Party modifier on every supported size is independently unique and contains its promised rule', () => {
  for (const size of [5, 6, 7, 8, 9, 10] as const) for (const modifier of STRUCTURAL_MODIFIERS) {
    const puzzle = generatePartyPuzzle({ size, modifier, difficulty: 'Easy', seed: 'party-contract' });
    assert.deepEqual(verifyPuzzle(puzzle), [], `${size}:${modifier}`);
    assert.equal(puzzle.partyModifier, modifier);
    assert.equal(oracle(puzzle).count, 1, `${size}:${modifier}`);
    assert.equal(isSolved(puzzle, puzzle.solution), true);
    if (modifier === 'blackout') {
      assert.ok(puzzle.blocked?.some(Boolean));
      const runs = [...getSegments(puzzle).rows, ...getSegments(puzzle).columns];
      assert.ok(runs.filter(run => run.length === 1).length / runs.length <= .3);
      assert.ok(new Set(runs.map(run => run.length)).size >= 3);
      puzzle.blocked?.forEach((value, i) => { if (value) assert.equal(puzzle.solution[i] + puzzle.givens[i], 0); });
    } else if (modifier === 'parity') assert.ok(puzzle.constraints?.parity?.length);
    else if (modifier === 'forbidden') assert.ok(puzzle.constraints?.forbidden?.length);
    else if (modifier === 'rising') assert.ok(puzzle.constraints?.paths?.length);
    else if (modifier !== 'standard') assert.ok(puzzle.constraints?.links?.length);
  }
});

test('Party generation is deterministic and keeps every selected baseline difficulty available', () => {
  for (const difficulty of ['Medium', 'Hard'] as const) for (const modifier of STRUCTURAL_MODIFIERS) {
    const options = { size: 7 as const, modifier, difficulty, seed: 'party-difficulty', notesRule: 'single' as const };
    const puzzle = generatePartyPuzzle(options);
    assert.equal(puzzle.difficulty, difficulty);
    assert.equal(puzzle.notesRule, 'single');
    assert.deepEqual(puzzle, generatePartyPuzzle(options));
    assert.equal(oracle(puzzle).count, 1);
  }
});

const blank: Puzzle = { id: 'rules', size: 5, title: 'Rules', difficulty: 'Easy', description: '', givens: Array(25).fill(0), solution: [], rightWalls: Array(25).fill(false), bottomWalls: Array(25).fill(false) };
test('blackout breaks both runs, rejects play in a hole, and navigation skips it', () => {
  const blocked = Array<boolean>(25).fill(false); blocked[2] = blocked[10] = true;
  const puzzle = { ...blank, blocked };
  assert.deepEqual(getSegments(puzzle).rows[0], [0, 1]);
  assert.deepEqual(getSegments(puzzle).rows[1], [3, 4]);
  assert.deepEqual(getSegments(puzzle).columns[0], [0, 5]);
  assert.deepEqual(getCandidates(puzzle, blank.givens, 2), []);
  assert.equal(nextEditableCell(puzzle, 1, 'ArrowRight'), 3);
  assert.equal(nextEditableCell(puzzle, 5, 'ArrowDown'), 15);
  const state = createSession(puzzle);
  assert.equal(sessionReducer(state, { type: 'set-value', index: 2, value: 1, puzzle }), state);
  assert.equal(sessionReducer(state, { type: 'toggle-note', index: 2, value: 1, puzzle }), state);
  const values = [...state.values]; values[2] = 1;
  assert.ok(getConflicts(puzzle, values).has(2));
  assert.equal(isBoardFilled(puzzle, values), false);
  assert.equal(restoreSession(puzzle, { ...serializeSession(state), values }), null);
});

test('visible Party conflicts never compare a legal guess with a hidden answer', () => {
  const parity = { ...blank, constraints: { parity: [{ cell: 0, parity: 'odd' as const }] } };
  let values = Array<number>(25).fill(0); values[0] = 2;
  assert.ok(getConflicts(parity, values).has(0));
  values[0] = 3; assert.equal(getConflicts(parity, values).size, 0);
  const twins = { ...blank, constraints: { links: [{ kind: 'equal' as const, cells: [0, 6] as [number, number] }] } };
  values[6] = 1; assert.deepEqual([...getConflicts(twins, values)].sort(), [0, 6]);
  values[6] = 0; assert.equal(getConflicts(twins, values).size, 0);
  const forbidden = { ...blank, constraints: { forbidden: [{ cell: 0, value: 3 }] } };
  assert.ok(getConflicts(forbidden, values).has(0));
  const sums = { ...blank, constraints: { links: [{ kind: 'sum' as const, cells: [0, 6] as [number, number], total: 3 }] } };
  assert.ok(getConflicts(sums, values).has(0));
  const path = { ...blank, constraints: { paths: [[0, 1, 2]] } };
  values = Array(25).fill(0); values[0] = 3; values[2] = 4;
  assert.deepEqual([...getConflicts(path, values)].sort(), [0, 2]);
});

test('notes restrictions apply to edits and restored undo/redo snapshots', () => {
  for (const notesRule of ['none', 'single'] as const) {
    const puzzle = { ...blank, notesRule }, initial = createSession(puzzle);
    const first = sessionReducer(initial, { type: 'toggle-note', index: 0, value: 1, puzzle });
    if (notesRule === 'none') assert.equal(first, initial);
    else {
      const next = sessionReducer(first, { type: 'toggle-note', index: 0, value: 2, puzzle });
      assert.deepEqual(next.notes[0], [2]);
      assert.deepEqual(sessionReducer(next, { type: 'undo' }).notes[0], [1]);
    }
    const notes = initial.notes.map((row, i) => i ? row : [1, 2]);
    assert.equal(restoreSession(puzzle, { ...serializeSession(initial), notes }), null);
    assert.equal(restoreSession(puzzle, { ...serializeSession(initial), future: [{ values: initial.values, notes }] }), null);
  }
});

test('public rule parser rejects malformed geometry and oversized or contradictory structures', () => {
  assert.deepEqual(readPuzzleRules({}, 5), {});
  for (const raw of [{ blocked: Array(25).fill(true) }, { blocked: Array(24).fill(false) }, { blocked: new Array(25) }, { notesRule: 'many' }, { partyModifier: 'surprise' }, { constraints: { answer: [1] } }, { constraints: { links: Array(13).fill({ kind: 'equal', cells: [0, 6] }) } }, { constraints: { paths: [[0, 6]] } }, { constraints: { parity: [{ cell: 0, parity: 'odd' }, { cell: 0, parity: 'even' }] } }, { constraints: { links: [{ kind: 'sum', cells: [0, 6] }] } }]) assert.equal(readPuzzleRules(raw, 5), null);
  const blocked = Array(25).fill(false); blocked[0] = true;
  assert.equal(readPuzzleRules({ blocked, constraints: { forbidden: [{ cell: 0, value: 1 }] } }, 5), null);
});
