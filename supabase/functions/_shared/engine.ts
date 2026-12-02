// Generated from src/game/engine.ts by npm run supabase:sync.
// Edit the source file, then run the sync command.
/** One Up rules: every wall-delimited run is a permutation of 1..run.length. */
export type Difficulty = 'Easy' | 'Medium' | 'Hard';
export const STRUCTURAL_MODIFIERS = ['standard', 'blackout', 'parity', 'twins', 'consecutive', 'forbidden', 'rising', 'sums'] as const;
export type StructuralModifier = typeof STRUCTURAL_MODIFIERS[number];
export type NoteRule = 'normal' | 'none' | 'single';
export interface PuzzleConstraints {
  parity?: { cell: number; parity: 'odd' | 'even' }[];
  links?: { kind: 'equal' | 'consecutive' | 'sum'; cells: [number, number]; total?: number }[];
  forbidden?: { cell: number; value: number }[];
  paths?: number[][];
}
export interface PuzzleRules {
  blocked?: boolean[];
  constraints?: PuzzleConstraints;
  notesRule?: NoteRule;
  partyModifier?: StructuralModifier;
}

/** Read only public rule fields, with bounded work and no references to blocked cells. */
export function readPuzzleRules(raw: unknown, size: number): PuzzleRules | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Number.isInteger(size) || size < 1 || size > 10) return null;
  const source = raw as Record<string, unknown>, count = size * size, rules: PuzzleRules = {};
  if (source.blocked !== undefined) {
    if (!Array.isArray(source.blocked) || source.blocked.length !== count || Array.from(source.blocked).some(value => typeof value !== 'boolean') || source.blocked.every(Boolean)) return null;
    rules.blocked = [...source.blocked];
  }
  if (source.notesRule !== undefined) {
    if (!['normal', 'none', 'single'].includes(source.notesRule as string)) return null;
    rules.notesRule = source.notesRule as NoteRule;
  }
  if (source.partyModifier !== undefined) {
    if (!STRUCTURAL_MODIFIERS.includes(source.partyModifier as StructuralModifier)) return null;
    rules.partyModifier = source.partyModifier as StructuralModifier;
  }
  const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
  const keys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).every(key => allowed.includes(key));
  const cell = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < count && !rules.blocked?.[value];
  if (source.constraints !== undefined) {
    const input = source.constraints;
    if (!record(input) || !keys(input, ['parity', 'links', 'forbidden', 'paths'])) return null;
    const out: PuzzleConstraints = {}, seen = new Set<string>();
    if (input.parity !== undefined) {
      if (!Array.isArray(input.parity) || input.parity.length > 100) return null;
      out.parity = [];
      for (const item of input.parity) {
        if (!record(item) || !keys(item, ['cell', 'parity']) || !cell(item.cell) || !['odd', 'even'].includes(item.parity as string) || seen.has(`p:${item.cell}`)) return null;
        seen.add(`p:${item.cell}`); out.parity.push({ cell: item.cell, parity: item.parity as 'odd' | 'even' });
      }
    }
    if (input.links !== undefined) {
      if (!Array.isArray(input.links) || input.links.length > 12) return null;
      out.links = [];
      for (const item of input.links) {
        if (!record(item) || !keys(item, ['kind', 'cells', 'total']) || !['equal', 'consecutive', 'sum'].includes(item.kind as string) || !Array.isArray(item.cells) || item.cells.length !== 2 || !cell(item.cells[0]) || !cell(item.cells[1]) || item.cells[0] === item.cells[1]) return null;
        if (item.kind === 'sum' ? !Number.isInteger(item.total) || (item.total as number) < 2 || (item.total as number) > size * 2 : item.total !== undefined) return null;
        const key = `l:${item.kind}:${Math.min(...item.cells)}:${Math.max(...item.cells)}`;
        if (seen.has(key)) return null;
        seen.add(key); out.links.push({ kind: item.kind as 'equal' | 'consecutive' | 'sum', cells: [...item.cells] as [number, number], ...(item.kind === 'sum' ? { total: item.total as number } : {}) });
      }
    }
    if (input.forbidden !== undefined) {
      if (!Array.isArray(input.forbidden) || input.forbidden.length > 100) return null;
      out.forbidden = [];
      for (const item of input.forbidden) {
        if (!record(item) || !keys(item, ['cell', 'value']) || !cell(item.cell) || !Number.isInteger(item.value) || (item.value as number) < 1 || (item.value as number) > size) return null;
        const key = `f:${item.cell}:${item.value}`;
        if (seen.has(key)) return null;
        seen.add(key); out.forbidden.push({ cell: item.cell, value: item.value as number });
      }
    }
    if (input.paths !== undefined) {
      if (!Array.isArray(input.paths) || input.paths.length > 8) return null;
      out.paths = [];
      for (const path of input.paths) {
        if (!Array.isArray(path) || path.length < 2 || path.length > size || !path.every(cell) || new Set(path).size !== path.length) return null;
        for (let i = 1; i < path.length; i++) if (Math.abs(Math.floor(path[i] / size) - Math.floor(path[i - 1] / size)) + Math.abs(path[i] % size - path[i - 1] % size) !== 1) return null;
        const key = `r:${path.join(',')}`;
        if (seen.has(key)) return null;
        seen.add(key); out.paths.push([...path]);
      }
    }
    rules.constraints = out;
  }
  return rules;
}

export function isBlocked(puzzle: Pick<Puzzle, 'blocked'>, index: number): boolean { return puzzle.blocked?.[index] === true; }
export function isBoardFilled(puzzle: Pick<Puzzle, 'size' | 'blocked'>, values: readonly number[]): boolean {
  return values.length === puzzle.size ** 2 && Array.from(values).every((value, index) => isBlocked(puzzle, index) ? value === 0 : Number.isInteger(value) && value > 0 && value <= puzzle.size);
}

export interface Puzzle extends PuzzleRules {
  id: string;
  title: string;
  size: number;
  difficulty: Difficulty;
  description: string;
  /** 0 marks an empty cell. All cell arrays are row-major. */
  givens: number[];
  solution: number[];
  /** A true value adds a wall to the right/bottom of that cell. */
  rightWalls: boolean[];
  bottomWalls: boolean[];
}

export interface Segments {
  rows: number[][];
  columns: number[][];
}

export function getSegments(puzzle: Puzzle): Segments {
  const { size, rightWalls, bottomWalls } = puzzle;
  const rows: number[][] = [];
  const columns: number[][] = [];
  for (let row = 0; row < size; row++) {
    let run: number[] = [];
    for (let column = 0; column < size; column++) {
      const cell = row * size + column;
      if (isBlocked(puzzle, cell)) {
        if (run.length) rows.push(run);
        run = []; continue;
      }
      run.push(cell);
      if (column === size - 1 || rightWalls[cell]) {
        rows.push(run);
        run = [];
      }
    }
  }
  for (let column = 0; column < size; column++) {
    let run: number[] = [];
    for (let row = 0; row < size; row++) {
      const cell = row * size + column;
      if (isBlocked(puzzle, cell)) {
        if (run.length) columns.push(run);
        run = []; continue;
      }
      run.push(cell);
      if (row === size - 1 || bottomWalls[cell]) {
        columns.push(run);
        run = [];
      }
    }
  }
  return { rows, columns };
}

function cellSegments(puzzle: Puzzle, index: number): number[][] {
  const { rows, columns } = getSegments(puzzle);
  return [...rows, ...columns].filter((run) => run.includes(index));
}

export function getCellLimit(puzzle: Puzzle, index: number): number {
  if (!Number.isInteger(index) || index < 0 || index >= puzzle.size ** 2) return 0;
  if (isBlocked(puzzle, index)) return 0;
  const runs = cellSegments(puzzle, index);
  return runs.length ? Math.min(...runs.map(run => run.length)) : 0;
}

/** Rule conflicts only: an incorrect guess can still be a legal partial move. */
export function getConflicts(puzzle: Puzzle, values: number[]): Set<number> {
  const conflicts = new Set<number>();
  const { rows, columns } = getSegments(puzzle);
  for (const run of [...rows, ...columns]) {
    const seen = new Map<number, number[]>();
    for (const index of run) {
      const value = values[index] ?? 0;
      if (value === 0) continue;
      if (!Number.isInteger(value) || value < 1 || value > run.length) {
        conflicts.add(index);
      }
      const matches = seen.get(value) ?? [];
      matches.push(index);
      seen.set(value, matches);
    }
    for (const duplicates of seen.values()) {
      if (duplicates.length > 1) duplicates.forEach((index) => conflicts.add(index));
    }
  }
  values.forEach((value, index) => { if (isBlocked(puzzle, index) && value !== 0) conflicts.add(index); });
  for (const rule of puzzle.constraints?.parity ?? []) {
    const value = values[rule.cell];
    if (value && value % 2 !== (rule.parity === 'odd' ? 1 : 0)) conflicts.add(rule.cell);
  }
  for (const rule of puzzle.constraints?.forbidden ?? []) if (values[rule.cell] === rule.value) conflicts.add(rule.cell);
  for (const rule of puzzle.constraints?.links ?? []) {
    const [a, b] = rule.cells, left = values[a], right = values[b];
    if (!left && !right) continue;
    const accepts = (x: number, y: number) => rule.kind === 'equal' ? x === y : rule.kind === 'consecutive' ? Math.abs(x - y) === 1 : x + y === rule.total;
    if (left && right) {
      if (!accepts(left, right)) { conflicts.add(a); conflicts.add(b); }
    } else {
      const filled = left ? a : b, empty = left ? b : a, value = left || right;
      if (!Array.from({ length: getCellLimit(puzzle, empty) }, (_, i) => i + 1).some(other => accepts(value, other))) conflicts.add(filled);
    }
  }
  for (const path of puzzle.constraints?.paths ?? []) for (let i = 0; i < path.length; i++) {
    const value = values[path[i]];
    if (!value) continue;
    if (value < i + 1 || path.some((cell, j) => j > i && value + j - i > getCellLimit(puzzle, cell))) conflicts.add(path[i]);
    for (let j = i + 1; j < path.length; j++) if (values[path[j]] && values[path[j]] - value < j - i) { conflicts.add(path[i]); conflicts.add(path[j]); }
  }
  return conflicts;
}

/** Mark editable cells that break a visible rule, without consulting the answer. */
export function getMistakes(puzzle: Puzzle, values: number[]): Set<number> {
  return new Set([...getConflicts(puzzle, values)].filter(index => !puzzle.givens[index]));
}

export function isSolved(puzzle: Puzzle, values: number[]): boolean {
  if (values.length !== puzzle.size ** 2) return false;
  if (!isBoardFilled(puzzle, values)) return false;
  if (puzzle.givens.some((given, index) => given !== 0 && values[index] !== given)) return false;
  return getConflicts(puzzle, values).size === 0;
}

/** Legal notes for this cell, considering both runs and ignoring its current value. */
export function getCandidates(puzzle: Puzzle, values: number[], index: number): number[] {
  const limit = getCellLimit(puzzle, index);
  if (limit === 0) return [];
  const used = new Set<number>();
  for (const run of cellSegments(puzzle, index)) {
    for (const other of run) if (other !== index && values[other]) used.add(values[other]);
  }
  return Array.from({ length: limit }, (_, position) => position + 1).filter(
    (value) => {
      if (used.has(value)) return false;
      const trial = [...values]; trial[index] = value;
      return !getConflicts(puzzle, trial).has(index);
    },
  );
}

/** Authoring integrity check; uniqueness is checked separately by the library tests. */
export function verifyPuzzle(puzzle: Puzzle): string[] {
  const errors: string[] = [];
  if (!Number.isInteger(puzzle.size) || puzzle.size < 1 || puzzle.size > 10) {
    return ['Board size must be an integer from 1 to 10.'];
  }
  const count = puzzle.size ** 2;
  if (!readPuzzleRules(puzzle, puzzle.size)) return ['Puzzle rules are invalid.'];
  for (const field of ['givens', 'solution', 'rightWalls', 'bottomWalls'] as const) {
    if (!Array.isArray(puzzle[field]) || puzzle[field].length !== count) {
      errors.push(`${field} must contain exactly ${count} cells.`);
    }
  }
  if (errors.length) return errors;
  if (Array.from(puzzle.rightWalls).some((wall) => typeof wall !== 'boolean') ||
      Array.from(puzzle.bottomWalls).some((wall) => typeof wall !== 'boolean')) {
    errors.push('Wall arrays must contain booleans.');
  }
  if (Array.from(puzzle.solution).some((value, index) => !Number.isInteger(value) || (isBlocked(puzzle, index) ? value !== 0 : value < 1 || value > puzzle.size))) {
    errors.push('Solution must contain a valid number in every cell.');
  }
  if (getConflicts(puzzle, puzzle.solution).size) errors.push('Stored solution violates a run.');
  if (Array.from(puzzle.givens).some((value, index) => !Number.isInteger(value) || value < 0 ||
      (isBlocked(puzzle, index) && value !== 0) || (value !== 0 && value !== puzzle.solution[index]))) {
    errors.push('Clues must be zero or match the stored solution.');
  }
  return errors;
}
