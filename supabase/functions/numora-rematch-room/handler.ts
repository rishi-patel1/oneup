import { generatePuzzle, type GeneratedPuzzle } from '../_shared/generator.ts';
import { generatePartyPuzzle } from '../_shared/party-generator.ts';
import type { Difficulty, NoteRule, StructuralModifier } from '../_shared/engine.ts';

export class RematchRequestError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

export interface RematchUser { id: string; token: string }
export type GridPhase = 'lobby' | 'finished';
export interface PrepareSettings { matchMode: 'classic' | 'party'; partyVersion: number | null; newMatch: boolean }

interface Dependencies {
  authenticate: (request: Request) => Promise<RematchUser | null>;
  getRoom: (token: string, code: string) => Promise<unknown>;
  getPartyContext?: (token: string, code: string, roundId: string) => Promise<unknown>;
  prepareGrid: (hostId: string, code: string, roundId: string, phase: GridPhase, puzzle: GeneratedPuzzle, settings?: PrepareSettings) => Promise<string>;
  generate?: typeof generatePuzzle;
  generateParty?: typeof generatePartyPuzzle;
  chooseMystery?: () => StructuralModifier;
  chooseMysterySize?: () => 5 | 6 | 7 | 8 | 9 | 10;
  chooseMysteryDifficulty?: () => Difficulty;
  chooseMysteryNotes?: () => NoteRule;
  corsHeaders: Record<string, string>;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const modifiers: StructuralModifier[] = ['blackout', 'parity', 'twins', 'consecutive', 'forbidden', 'rising', 'sums'];
const sizes = [5, 6, 7, 8, 9, 10] as const;
const levels: Difficulty[] = ['Easy', 'Medium', 'Hard'];
const notes: NoteRule[] = ['normal', 'none', 'single'];
const randomChoice = <T>(choices: readonly T[]): T => choices[crypto.getRandomValues(new Uint32Array(1))[0] % choices.length];

/** A verified host can prepare only the lobby or finished round they actually viewed. */
export function createRematchHandler(dependencies: Dependencies) {
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), {
    status, headers: { ...dependencies.corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') return new Response('ok', { headers: dependencies.corsHeaders });
    if (request.method !== 'POST') return reply(405, { error: 'Use POST to prepare another round.' });
    try {
      const user = await dependencies.authenticate(request);
      if (!user) return reply(401, { error: 'Connect to the room before starting another round.' });
      const raw = await request.text();
      if (raw.length > 4096) return reply(413, { error: 'The next-round request is too large.' });
      let body: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!record(parsed)) throw new Error();
        body = parsed;
      } catch { return reply(400, { error: 'Enter the room and current round as JSON.' }); }
      const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
      const roundId = typeof body.round_id === 'string' ? body.round_id.trim().toLowerCase() : '';
      if (!/^[A-Z0-9]{6}$/.test(code) || !uuid.test(roundId)) {
        return reply(400, { error: 'Reconnect to the room before starting another round.' });
      }
      // Legacy rematches keep their existing settings and require a finished race.
      const phase = body.phase === undefined ? 'finished' : body.phase;
      if (phase !== 'lobby' && phase !== 'finished') return reply(400, { error: 'Choose a lobby or finished-round grid phase.' });
      if ((body.size !== undefined && ![5, 6, 7, 8, 9, 10].includes(body.size as number)) ||
        (body.difficulty !== undefined && !['Easy', 'Medium', 'Hard'].includes(body.difficulty as string))) {
        return reply(400, { error: 'Choose a grid size from 5 through 10 and a difficulty.' });
      }
      if ((body.party_version !== undefined && (!Number.isSafeInteger(body.party_version) || (body.party_version as number) < 0)) ||
        (body.new_match !== undefined && typeof body.new_match !== 'boolean')) return reply(400, { error: 'Reconnect to load the current match and Party choices.' });

      // Check the caller's scoped membership and host status before generating a board.
      const state = await dependencies.getRoom(user.token, code);
      if (!record(state) || !record(state.room)) throw new Error('Unexpected room context.');
      const room = state.room;
      if (room.code !== code || typeof room.host_id !== 'string' || !uuid.test(room.host_id) ||
        typeof room.round_id !== 'string' || !uuid.test(room.round_id)) throw new Error('Unexpected room context.');
      if (room.host_id.toLowerCase() !== user.id.toLowerCase()) {
        return reply(403, { error: 'Only the room host can apply a grid choice.' });
      }
      if (room.round_id.toLowerCase() !== roundId) return reply(409, { error: 'The room has already moved to another round. Reconnect to continue.' });
      if (room.status !== phase) return reply(409, { error: 'The grid voting phase has changed. Reconnect to see the current choice.' });
      if (![5, 6, 7, 8, 9, 10].includes(room.size as number) || !['Easy', 'Medium', 'Hard'].includes(room.difficulty as string)) {
        throw new Error('Unexpected room settings.');
      }
      const match = state.match;
      if (match !== undefined && match !== null && (!record(match) || !['classic', 'party'].includes(match.mode as string) || !['setup', 'running', 'finished'].includes(match.status as string))) throw new Error('Unexpected match context.');
      const mode = record(match) ? match.mode as 'classic' | 'party' : null;
      if (body.new_match && (!mode || !record(match) || match.status !== 'finished' || phase !== 'finished')) return reply(409, { error: 'Finish the match before starting a rematch.' });
      if (record(match) && match.status === 'finished' && !body.new_match) return reply(409, { error: 'The match is complete. Start a rematch to play again.' });
      const options = {
        size: (body.size ?? room.size) as 5 | 6 | 7 | 8 | 9 | 10,
        difficulty: (body.difficulty ?? room.difficulty) as Difficulty,
        seed: crypto.randomUUID(),
      };
      let puzzle: GeneratedPuzzle;
      let partyVersion: number | null = null;
      if (mode === 'party' && phase === 'lobby') {
        if (body.party_version === undefined) return reply(409, { error: 'The Party choices changed. Refresh before applying this round.' });
        if (!dependencies.getPartyContext) throw new Error('Party context unavailable.');
        const context = await dependencies.getPartyContext(user.token, code, roundId);
        if (!record(context) || !Number.isSafeInteger(context.version) || (context.version as number) < 0 ||
          !['mystery', 'choose'].includes(context.selection as string) ||
          (context.ballot_version !== undefined && context.ballot_version !== 2)) throw new Error('Unexpected Party context.');
        if (context.version !== body.party_version) return reply(409, { error: 'The Party choices changed. Refresh before applying this round.' });
        const unified = context.ballot_version === 2;
        let partyOptions = options;
        let notesRule: unknown = context.notes_rule;
        if (unified) {
          if (context.selection === 'mystery') {
            if (context.size !== null || context.difficulty !== null || context.modifier !== null || context.notes_rule !== null) throw new Error('Unexpected Mystery context.');
            partyOptions = { ...options, size: dependencies.chooseMysterySize?.() ?? randomChoice(sizes), difficulty: dependencies.chooseMysteryDifficulty?.() ?? randomChoice(levels) };
            notesRule = dependencies.chooseMysteryNotes?.() ?? randomChoice(notes);
          } else {
            if (!sizes.includes(context.size as typeof sizes[number]) || !levels.includes(context.difficulty as Difficulty)) throw new Error('Unexpected round grid.');
            partyOptions = { ...options, size: context.size as typeof sizes[number], difficulty: context.difficulty as Difficulty };
          }
        }
        if (!sizes.includes(partyOptions.size) || !levels.includes(partyOptions.difficulty) || !notes.includes(notesRule as NoteRule)) throw new Error('Unexpected Party settings.');
        const modifier = context.selection === 'mystery'
          ? (dependencies.chooseMystery?.() ?? randomChoice(modifiers))
          : context.modifier;
        if (!['standard', ...modifiers].includes(modifier as StructuralModifier) || (context.selection === 'mystery' && modifier === 'standard')) throw new Error('Unexpected Party modifier.');
        partyVersion = context.version as number;
        puzzle = (dependencies.generateParty ?? generatePartyPuzzle)({ ...partyOptions, modifier: modifier as StructuralModifier, notesRule: notesRule as NoteRule });
      } else puzzle = (dependencies.generate ?? generatePuzzle)(options);
      // The database locks the room and repeats authorization/round checks atomically.
      const nextCode = await dependencies.prepareGrid(user.id, code, roundId, phase, puzzle, mode ? { matchMode: mode, partyVersion, newMatch: body.new_match === true } : undefined);
      if (nextCode !== code) throw new Error('Unexpected room code.');
      return reply(201, { code });
    } catch (cause) {
      if (cause instanceof RematchRequestError) return reply(cause.status, { error: cause.message });
      if (cause instanceof Error && /search budget/.test(cause.message)) {
        return reply(503, { error: 'We couldn’t build the next puzzle just now. Please try again.' });
      }
      return reply(500, { error: 'The next round could not be prepared. Please try again.' });
    }
  };
}
