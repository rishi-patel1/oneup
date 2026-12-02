// Generated from src/game/party-generator.ts by npm run supabase:sync.
// Edit the source file, then run the sync command.
import { getCellLimit, getSegments, verifyPuzzle, type NoteRule, type Puzzle, type PuzzleConstraints, type StructuralModifier, STRUCTURAL_MODIFIERS } from './engine.ts';
import { generatePuzzle, getGeneratedPuzzleId, normalizeSeed, type GeneratedPuzzle, type GenerationOptions } from './generator.ts';
import { analyzeDifficulty, solvePuzzle } from './solver.ts';

export interface PartyGenerationOptions extends GenerationOptions { modifier: StructuralModifier; notesRule?: NoteRule }

function randomFor(text: string) {
  let state = 2166136261;
  for (let i = 0; i < text.length; i++) state = Math.imul(state ^ text.charCodeAt(i), 16777619) >>> 0;
  return () => { state = (state + 0x6d2b79f5) >>> 0; let value = state; value = Math.imul(value ^ value >>> 15, value | 1); value ^= value + Math.imul(value ^ value >>> 7, value | 61); return ((value ^ value >>> 14) >>> 0) / 4294967296; };
}
function shuffled<T>(input: T[], random: () => number): T[] {
  const items = [...input];
  for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [items[i], items[j]] = [items[j], items[i]]; }
  return items;
}
function neighbour(size: number, a: number, b: number) { return Math.abs(Math.floor(a / size) - Math.floor(b / size)) + Math.abs(a % size - b % size) === 1; }
function constraintsFor(puzzle: Puzzle, modifier: StructuralModifier, random: () => number): PuzzleConstraints | null {
  const { size, solution } = puzzle;
  const cells = shuffled(solution.map((_, i) => i).filter(i => solution[i] && getCellLimit(puzzle, i) > 1), random);
  const amount = Math.max(2, Math.min(5, Math.floor(size / 2)));
  if (modifier === 'parity') return { parity: cells.slice(0, amount).map(cell => ({ cell, parity: solution[cell] % 2 ? 'odd' : 'even' })) };
  if (modifier === 'forbidden') return { forbidden: cells.slice(0, amount).map(cell => {
    const options = shuffled(Array.from({ length: getCellLimit(puzzle, cell) }, (_, i) => i + 1).filter(value => value !== solution[cell]), random);
    return { cell, value: options[0] };
  }) };
  if (modifier === 'rising') {
    const walk = (path: number[]): number[] | null => {
      if (path.length >= 3) return path;
      const last = path[path.length - 1];
      for (const next of cells) if (!path.includes(next) && neighbour(size, last, next) && solution[next] > solution[last]) { const found = walk([...path, next]); if (found) return found; }
      return null;
    };
    for (const first of cells) { const path = walk([first]); if (path) return { paths: [path] }; }
    return null;
  }
  const runs = [...getSegments(puzzle).rows, ...getSegments(puzzle).columns];
  const links: NonNullable<PuzzleConstraints['links']> = [], used = new Set<number>();
  for (const a of cells) for (const b of cells) {
    if (a === b || used.has(a) || used.has(b)) continue;
    const sameRun = runs.some(run => run.includes(a) && run.includes(b));
    const valid = modifier === 'twins' ? solution[a] === solution[b] && !sameRun
      : modifier === 'consecutive' ? neighbour(size, a, b) && Math.abs(solution[a] - solution[b]) === 1 && !runs.some(run => run.length === 2 && run.includes(a) && run.includes(b))
      : modifier === 'sums' ? !sameRun && solution[a] !== solution[b] && solution[a] + solution[b] >= 5 : false;
    if (!valid) continue;
    links.push({ kind: modifier === 'twins' ? 'equal' : modifier === 'consecutive' ? 'consecutive' : 'sum', cells: [a, b], ...(modifier === 'sums' ? { total: solution[a] + solution[b] } : {}) });
    used.add(a); used.add(b);
    if (links.length >= Math.min(3, Math.floor(size / 2))) return { links };
  }
  return links.length ? { links } : null;
}

/** Blackout geometry is solved before any clue is removed, never cut from a solved board. */
function blackout(base: GeneratedPuzzle, random: () => number): Puzzle | null {
  const { size } = base, count = size * size;
  for (let attempt = 0; attempt < 128; attempt++) {
    const blocked = Array<boolean>(count).fill(false);
    const target = Math.max(1, Math.floor(count * 0.055));
    const diagonal = shuffled(Array.from({ length: size }, (_, i) => i * size + i), random);
    if (target % 2) blocked[diagonal[0]] = true;
    const pairs = shuffled(Array.from({ length: count }, (_, i) => i).filter(i => Math.floor(i / size) < i % size), random);
    for (const index of pairs.slice(0, Math.floor(target / 2))) { blocked[index] = true; blocked[(index % size) * size + Math.floor(index / size)] = true; }
    const candidate: Puzzle = { ...base, blocked, givens: Array<number>(count).fill(0), solution: [] };
    const runs = [...getSegments(candidate).rows, ...getSegments(candidate).columns];
    if (runs.filter(run => run.length === 1).length > runs.length * .3 || new Set(runs.map(run => run.length)).size < 3 || !runs.some(run => run.length >= Math.ceil(size / 2))) continue;
    const construction = solvePuzzle(candidate, { limit: 1, maxNodes: 3000, random });
    if (construction.count && !construction.exhausted) return { ...candidate, solution: construction.solutions[0], givens: [...construction.solutions[0]] };
  }
  return null;
}

/** Difficulty is the selected baseline; Party rules can change the measured technique rating. */
export function generatePartyPuzzle(input: PartyGenerationOptions): GeneratedPuzzle {
  const seed = normalizeSeed(input.seed), notesRule = input.notesRule ?? 'normal';
  if (!STRUCTURAL_MODIFIERS.includes(input.modifier) || !['normal', 'none', 'single'].includes(notesRule)) throw new Error('Choose an available Party challenge and notes rule.');
  getGeneratedPuzzleId({ ...input, seed });
  const random = randomFor(`party-v1\0${input.size}\0${input.difficulty}\0${seed}\0${input.modifier}`);
  for (let attempt = 0; attempt < 8; attempt++) {
    const baseSeed = attempt ? `party-${Math.floor(random() * 0xffffffff).toString(36)}-${attempt}` : seed;
    let base: GeneratedPuzzle;
    try { base = generatePuzzle({ ...input, seed: baseSeed }); } catch { continue; }
    let puzzle: Puzzle = { ...base };
    if (input.modifier === 'blackout') { const found = blackout(base, random); if (!found) continue; puzzle = found; }
    else if (input.modifier !== 'standard') { const constraints = constraintsFor(puzzle, input.modifier, random); if (!constraints) continue; puzzle = { ...puzzle, constraints }; }
    puzzle = { ...puzzle, notesRule, partyModifier: input.modifier };
    // Each accepted removal has an exhaustive solution count. A spent budget keeps its clue.
    const clues = [...puzzle.givens];
    const marked = new Set<number>([
      ...(puzzle.constraints?.parity ?? []).map(rule => rule.cell), ...(puzzle.constraints?.forbidden ?? []).map(rule => rule.cell),
      ...(puzzle.constraints?.links ?? []).flatMap(rule => rule.cells), ...(puzzle.constraints?.paths ?? []).flat(),
    ]);
    const order = shuffled(clues.map((_, i) => i).filter(i => clues[i] && !puzzle.blocked?.[i]), random).sort((a, b) => Number(marked.has(b)) - Number(marked.has(a)));
    const maxRemovals = input.modifier === 'blackout' ? order.length : Math.min(24, order.length);
    for (const cell of order.slice(0, maxRemovals)) {
      const previous = clues[cell]; clues[cell] = 0;
      const proof = solvePuzzle({ ...puzzle, givens: clues }, { limit: 2, maxNodes: 3000 });
      if (proof.count !== 1 || proof.exhausted) clues[cell] = previous;
    }
    puzzle = { ...puzzle, id: `party-v1-${input.modifier}-${notesRule}-${input.size}-${input.difficulty.toLowerCase()}-${encodeURIComponent(seed)}`, givens: clues };
    if (verifyPuzzle(puzzle).length) continue;
    const proof = solvePuzzle(puzzle, { limit: 2, maxNodes: 10000 });
    if (proof.count !== 1 || proof.exhausted) continue;
    return { ...puzzle, generation: { version: base.generation.version, seed, requestedDifficulty: input.difficulty, rating: analyzeDifficulty(puzzle) } };
  }
  throw new Error('This Party layout could not be generated within its safe search budget. Try another grid.');
}
