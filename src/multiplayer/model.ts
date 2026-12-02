import { getConflicts, isBlocked, readPuzzleRules, type Difficulty, type NoteRule, type Puzzle, type StructuralModifier } from '../game/engine';

export type PublicPuzzle = Omit<Puzzle, 'solution'>;
export type RoomStatus = 'lobby' | 'racing' | 'finished';
export type GridVotePhase = 'lobby' | 'finished';
export interface GridChoice { size: 5 | 6 | 7 | 8 | 9 | 10; difficulty: Difficulty }
export type MatchMode = 'quick' | 'classic' | 'party';
export interface MatchStanding { user_id: string; nickname: string; points: number; wins: number; rank: number }
export interface MatchState {
  id: string;
  mode: 'classic' | 'party';
  total_rounds: 3 | 5;
  round_number: number;
  status: 'setup' | 'running' | 'finished';
  double_finale: boolean;
  completed_rounds: number;
  standings: MatchStanding[];
}
export interface PartyChoice { selection: 'mystery' | 'choose'; size: GridChoice['size']; difficulty: Difficulty; modifier: StructuralModifier; notes_rule: NoteRule }
export interface PartyVote extends PartyChoice { user_id: string }
export interface PartyState {
  version: number;
  prepared: boolean;
  selection: PartyChoice['selection'];
  size: GridChoice['size'] | null;
  difficulty: Difficulty | null;
  unified: boolean;
  modifier: StructuralModifier | null;
  notes_rule: NoteRule | null;
  votes: PartyVote[];
}
export const PARTY_MODIFIERS: readonly StructuralModifier[] = ['standard', 'blackout', 'parity', 'twins', 'consecutive', 'forbidden', 'rising', 'sums'];
export const NOTE_RULES: readonly NoteRule[] = ['normal', 'none', 'single'];

export interface RoomPlayer {
  user_id: string;
  nickname: string;
  ready: boolean;
  active: boolean;
  is_spectator: boolean;
  is_away: boolean;
  resume_ready: boolean;
  progress_count: number;
  finished_at: string | null;
  given_up_at: string | null;
  grid_vote: GridChoice | null;
  elapsed_ms: number | null;
  joined_at: string;
}

/** Round receipts retain a removed participant’s outcome without room membership. */
export interface RoomResult {
  user_id: string;
  nickname: string;
  finished_at: string | null;
  given_up_at: string | null;
  elapsed_ms: number | null;
  removed_at: string;
}

/** Public outcomes of the last archived round, independent of today's roster. */
export interface PreviousRoundResult {
  user_id: string;
  nickname: string;
  finished_at: string | null;
  given_up_at: string | null;
  elapsed_ms: number | null;
}

export interface PreviousRound {
  round_id: string;
  size: 5 | 6 | 7 | 8 | 9 | 10;
  difficulty: Difficulty;
  starts_at: string;
  finished_at: string;
  results: PreviousRoundResult[];
}

/** Solved and given-up players no longer take part in the current race. */
export function isPlayerDone(player: Pick<RoomPlayer, 'finished_at' | 'given_up_at'>): boolean {
  return player.finished_at !== null || player.given_up_at !== null;
}

export interface RoomState {
  room: {
    id: string;
    round_id: string;
    code: string;
    host_id: string;
    status: RoomStatus;
    size: 5 | 6 | 7 | 8 | 9 | 10;
    difficulty: Difficulty;
    starts_at: string | null;
    paused_at: string | null;
    resumes_at: string | null;
    paused_ms: number;
    pause_id: string | null;
    pause_version: number;
    created_at: string;
  };
  players: RoomPlayer[];
  removed_results: RoomResult[];
  previous_round: PreviousRound | null;
  match?: MatchState | null;
  party?: PartyState | null;
  self: { values: number[]; notes: number[][] } | null;
  puzzle: PublicPuzzle | null;
  server_now: string;
}

/** Once a new round is accepted, delayed responses can never reopen its predecessor. */
export function createRoomSnapshotGate() {
  let lastTime: string | null = null;
  let round = '';
  let pauseVersion = 0;
  let partyVersion = 0;
  const retired = new Set<string>();
  return (next: RoomState): boolean => {
    const timestamp = next.server_now;
    const nextPartyVersion = next.party?.version ?? 0;
    if (!Number.isFinite(Date.parse(timestamp)) || (lastTime !== null && compareDates(timestamp, lastTime) < 0) || retired.has(next.room.round_id) ||
      (round === next.room.round_id && (next.room.pause_version < pauseVersion || nextPartyVersion < partyVersion))) return false;
    if (round && round !== next.room.round_id) retired.add(round);
    round = next.room.round_id;
    pauseVersion = next.room.pause_version;
    partyVersion = nextPartyVersion;
    lastTime = timestamp;
    return true;
  };
}

/** Count only active solving time, including when the resume deadline passes between polls. */
export function getRoomTiming(room: RoomState['room'], now: number) {
  const start = room.starts_at ? Date.parse(room.starts_at) : Infinity;
  const pause = room.paused_at ? Date.parse(room.paused_at) : null;
  const resume = room.resumes_at ? Date.parse(room.resumes_at) : null;
  const paused = pause !== null && (resume === null || now < resume);
  const pendingPause = pause !== null && resume !== null && now >= resume ? resume - pause : 0;
  return {
    paused,
    resuming: paused && resume !== null,
    resumeSeconds: paused && resume !== null ? Math.max(1, Math.ceil((resume - now) / 1000)) : 0,
    elapsed: room.status === 'lobby' ? 0 : Math.max(0, (paused ? pause! : now) - start - room.paused_ms - pendingPause),
  };
}

/** Private target progress returned only by the server-authorized spectator RPC. */
export interface SpectatorState {
  room_id: string;
  player_id: string;
  values: number[];
  notes: number[][];
  updated_at: string;
  server_now: string;
}

/** Chat is scoped to a room, so it continues across rounds without carrying puzzle data. */
export interface ChatMessage {
  id: string;
  client_id: string;
  user_id: string;
  nickname: string;
  body: string;
  created_at: string;
}

export interface RoomChatState {
  room_id: string;
  expires_at: string;
  server_now: string;
  messages: ChatMessage[];
}

export class CompetitionInputError extends Error {}
export class RoomDataError extends Error {
  constructor() { super('The room returned unexpected data. Try reconnecting.'); }
}

const levels: Difficulty[] = ['Easy', 'Medium', 'Hard'];
const sizes = [5, 6, 7, 8, 9, 10];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const secretKeys = ['solution', 'seed', 'generation'];

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

export function normalizeRoomCode(value: string): string {
  const code = value.trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) throw new CompetitionInputError('Enter the six-character room code.');
  return code;
}

export function normalizeNickname(value: string): string {
  const nickname = value.trim().normalize('NFC').replace(/\s+/gu, ' ');
  const length = Array.from(nickname).length;
  if (length < 2 || length > 24 || /[\u0000-\u001f\u007f]/u.test(nickname)) {
    throw new CompetitionInputError('Choose a nickname between 2 and 24 characters.');
  }
  return nickname;
}

export function normalizeChatMessage(value: string): string {
  if (typeof value !== 'string') throw new CompetitionInputError('Write a message between 1 and 500 characters.');
  const body = value.trim().normalize('NFC');
  if (!body || Array.from(body).length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(body)) {
    throw new CompetitionInputError('Write a message between 1 and 500 characters without control characters.');
  }
  return body;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function ensure(condition: unknown): asserts condition {
  if (!condition) throw new RoomDataError();
}

function date(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function whole(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function parseMatch(raw: unknown): MatchState | null {
  if (raw === undefined || raw === null) return null;
  ensure(record(raw) && Object.keys(raw).every(key => ['id', 'mode', 'total_rounds', 'round_number', 'status', 'double_finale', 'completed_rounds', 'standings'].includes(key)));
  ensure(isUuid(raw.id) && (raw.mode === 'classic' || raw.mode === 'party') && (raw.total_rounds === 3 || raw.total_rounds === 5));
  ensure(whole(raw.round_number, 1, raw.total_rounds) && whole(raw.completed_rounds, 0, raw.round_number));
  ensure(['setup', 'running', 'finished'].includes(raw.status as string) && typeof raw.double_finale === 'boolean');
  ensure(raw.mode === 'party' || raw.double_finale === false);
  if (raw.status === 'setup') ensure(raw.completed_rounds === 0 && raw.round_number === 1);
  if (raw.status === 'finished') ensure(raw.completed_rounds === raw.total_rounds && raw.round_number === raw.total_rounds);
  ensure(Array.isArray(raw.standings) && raw.standings.length <= 40);
  const ids = new Set<string>();
  const standings = raw.standings.map(candidate => {
    ensure(record(candidate) && Object.keys(candidate).every(key => ['user_id', 'nickname', 'points', 'wins', 'rank'].includes(key)));
    ensure(isUuid(candidate.user_id) && typeof candidate.nickname === 'string');
    let nickname: string;
    try { nickname = normalizeNickname(candidate.nickname); } catch { throw new RoomDataError(); }
    const userId = candidate.user_id.toLowerCase();
    ensure(nickname === candidate.nickname && !ids.has(userId));
    ensure(whole(candidate.points, 0, 50) && whole(candidate.wins, 0, raw.total_rounds as number) && whole(candidate.rank, 1, 40));
    ids.add(userId);
    return { user_id: userId, nickname, points: candidate.points, wins: candidate.wins, rank: candidate.rank };
  });
  for (const standing of standings) ensure(standing.rank === 1 + standings.filter(other => other.points > standing.points).length);
  return { id: raw.id.toLowerCase(), mode: raw.mode, total_rounds: raw.total_rounds, round_number: raw.round_number,
    status: raw.status as MatchState['status'], double_finale: raw.double_finale, completed_rounds: raw.completed_rounds, standings };
}

function parseParty(raw: unknown, ballot: unknown, match: MatchState | null, players: RoomPlayer[], room: Pick<RoomState['room'], 'status' | 'size' | 'difficulty'>): PartyState | null {
  const { status } = room;
  if (raw === undefined || raw === null) { ensure(match?.mode !== 'party' && (ballot === undefined || ballot === null)); return null; }
  ensure(match?.mode === 'party' && record(raw));
  ensure(Object.keys(raw).every(key => ['version', 'prepared', 'selection', 'modifier', 'notes_rule', 'votes'].includes(key)));
  ensure(whole(raw.version, 0, Number.MAX_SAFE_INTEGER) && typeof raw.prepared === 'boolean' && (raw.selection === 'mystery' || raw.selection === 'choose'));
  ensure(raw.modifier === null || PARTY_MODIFIERS.includes(raw.modifier as StructuralModifier));
  ensure(raw.notes_rule === null || NOTE_RULES.includes(raw.notes_rule as NoteRule));
  if (raw.selection === 'mystery' && status === 'lobby') ensure(raw.modifier === null && raw.notes_rule === null);
  else ensure(raw.modifier !== null && raw.notes_rule !== null);
  ensure(Array.isArray(raw.votes) && raw.votes.length <= 8);
  const ids = new Set<string>();
  const votes = raw.votes.map(candidate => {
    ensure(record(candidate) && Object.keys(candidate).every(key => ['user_id', 'selection', 'modifier', 'notes_rule'].includes(key)));
    ensure(isUuid(candidate.user_id) && !ids.has(candidate.user_id.toLowerCase()));
    const userId = candidate.user_id.toLowerCase();
    ensure(players.some(player => player.user_id.toLowerCase() === userId && player.active && !player.is_spectator));
    ensure((candidate.selection === 'mystery' || candidate.selection === 'choose') && PARTY_MODIFIERS.includes(candidate.modifier as StructuralModifier) && NOTE_RULES.includes(candidate.notes_rule as NoteRule));
    ids.add(userId);
    return { user_id: userId, selection: candidate.selection, modifier: candidate.modifier, notes_rule: candidate.notes_rule,
      size: room.size, difficulty: room.difficulty } as PartyVote;
  });
  let size: GridChoice['size'] | null = raw.selection === 'mystery' && status === 'lobby' ? null : room.size;
  let difficulty: Difficulty | null = size === null ? null : room.difficulty;
  const unified = ballot !== undefined && ballot !== null;
  if (unified) {
    ensure(record(ballot) && Object.keys(ballot).every(key => ['version', 'size', 'difficulty', 'votes'].includes(key)) && ballot.version === 2);
    if (raw.selection === 'mystery' && status === 'lobby') ensure(ballot.size === null && ballot.difficulty === null);
    else {
      ensure(sizes.includes(ballot.size as number) && levels.includes(ballot.difficulty as Difficulty));
      size = ballot.size as GridChoice['size']; difficulty = ballot.difficulty as Difficulty;
      if (status !== 'lobby' || raw.prepared) ensure(size === room.size && difficulty === room.difficulty);
    }
    ensure(Array.isArray(ballot.votes) && ballot.votes.length === votes.length);
    const gridIds = new Set<string>();
    for (const candidate of ballot.votes) {
      ensure(record(candidate) && Object.keys(candidate).every(key => ['user_id', 'size', 'difficulty'].includes(key)));
      ensure(isUuid(candidate.user_id) && sizes.includes(candidate.size as number) && levels.includes(candidate.difficulty as Difficulty));
      const userId = candidate.user_id.toLowerCase();
      const vote = votes.find(item => item.user_id === userId);
      ensure(vote && !gridIds.has(userId));
      if (vote.selection === 'mystery') ensure(candidate.size === 6 && candidate.difficulty === 'Medium' && vote.modifier === 'blackout' && vote.notes_rule === 'normal');
      gridIds.add(userId); vote.size = candidate.size as GridChoice['size']; vote.difficulty = candidate.difficulty as Difficulty;
    }
  }
  return { version: raw.version, prepared: raw.prepared, selection: raw.selection, modifier: raw.modifier as StructuralModifier | null,
    notes_rule: raw.notes_rule as NoteRule | null, size, difficulty, unified, votes };
}

function ensureProgressRules(puzzle: PublicPuzzle, progress: { values: number[]; notes: number[][] }) {
  ensure(progress.values.every((value, index) => !isBlocked(puzzle, index) || (value === 0 && progress.notes[index].length === 0)));
  ensure(puzzle.notesRule !== 'none' || progress.notes.every(notes => notes.length === 0));
  ensure(puzzle.notesRule !== 'single' || progress.notes.every(notes => notes.length <= 1));
}

/** Preserve Postgres sub-millisecond ordering instead of collapsing it into a UUID tie. */
function compareDates(left: string, right: string): number {
  const milliseconds = Date.parse(left) - Date.parse(right);
  if (milliseconds !== 0) return milliseconds;
  const fraction = (value: string) => Number((/\.(\d+)(?:z|[+-]\d\d:?\d\d)$/i.exec(value)?.[1] ?? '').slice(3, 9).padEnd(6, '0'));
  return fraction(left) - fraction(right);
}

/** Archived standings contain outcomes only; a retired round never supplies a board. */
function parsePreviousRound(raw: unknown, currentRoundId: string, serverNow: string): PreviousRound | null {
  if (raw === undefined || raw === null) return null;
  ensure(record(raw) && Object.keys(raw).every(key => ['round_id', 'size', 'difficulty', 'starts_at', 'finished_at', 'results'].includes(key)));
  ensure(isUuid(raw.round_id) && raw.round_id.toLowerCase() !== currentRoundId.toLowerCase());
  ensure(sizes.includes(raw.size as number) && levels.includes(raw.difficulty as Difficulty));
  ensure(date(raw.starts_at) && date(raw.finished_at) && compareDates(raw.starts_at, raw.finished_at) <= 0 && compareDates(raw.finished_at, serverNow) <= 0);
  ensure(Array.isArray(raw.results));
  const results: PreviousRoundResult[] = [];
  const userIds = new Set<string>();
  for (const candidate of raw.results) {
    ensure(record(candidate) && Object.keys(candidate).every(key => ['user_id', 'nickname', 'finished_at', 'given_up_at', 'elapsed_ms'].includes(key)));
    ensure(isUuid(candidate.user_id) && typeof candidate.nickname === 'string');
    const userId = candidate.user_id.toLowerCase();
    ensure(!userIds.has(userId));
    let nickname: string;
    try { nickname = normalizeNickname(candidate.nickname); } catch { throw new RoomDataError(); }
    ensure(nickname === candidate.nickname);
    const solved = date(candidate.finished_at) && candidate.given_up_at === null && whole(candidate.elapsed_ms, 0, Number.MAX_SAFE_INTEGER);
    // Old archives can lack a give-up timestamp for an unscored departed player.
    const dnf = candidate.finished_at === null && (candidate.given_up_at === null || date(candidate.given_up_at)) && candidate.elapsed_ms === null;
    ensure(solved || dnf);
    const outcome = solved ? candidate.finished_at as string : candidate.given_up_at as string | null;
    if (outcome !== null) ensure(compareDates(raw.starts_at, outcome) <= 0 && compareDates(outcome, raw.finished_at) <= 0);
    userIds.add(userId);
    results.push({ user_id: userId, nickname, finished_at: candidate.finished_at as string | null, given_up_at: candidate.given_up_at as string | null, elapsed_ms: candidate.elapsed_ms as number | null });
  }
  return { round_id: raw.round_id.toLowerCase(), size: raw.size as PreviousRound['size'], difficulty: raw.difficulty as Difficulty, starts_at: raw.starts_at, finished_at: raw.finished_at, results };
}

/** Only current-room message text and server identities may cross the chat boundary. */
export function parseRoomChat(raw: unknown, expectedRoomId: string): RoomChatState {
  ensure(record(raw) && isUuid(expectedRoomId));
  ensure(Object.keys(raw).every(key => ['room_id', 'expires_at', 'server_now', 'messages'].includes(key)));
  ensure(isUuid(raw.room_id) && raw.room_id.toLowerCase() === expectedRoomId.toLowerCase());
  ensure(date(raw.server_now) && date(raw.expires_at) && compareDates(raw.expires_at, raw.server_now) > 0);
  ensure(Array.isArray(raw.messages) && raw.messages.length <= 100);
  const messages: ChatMessage[] = [];
  const ids = new Set<string>(), nonces = new Set<string>();
  for (const candidate of raw.messages) {
    ensure(record(candidate) && Object.keys(candidate).every(key => ['id', 'client_id', 'user_id', 'nickname', 'body', 'created_at'].includes(key)));
    ensure(isUuid(candidate.id) && isUuid(candidate.client_id) && isUuid(candidate.user_id));
    ensure(typeof candidate.nickname === 'string' && typeof candidate.body === 'string' && date(candidate.created_at));
    let nickname: string, body: string;
    try { nickname = normalizeNickname(candidate.nickname); body = normalizeChatMessage(candidate.body); } catch { throw new RoomDataError(); }
    ensure(nickname === candidate.nickname && body === candidate.body && compareDates(candidate.created_at, raw.server_now) <= 0);
    const id = candidate.id.toLowerCase(), clientId = candidate.client_id.toLowerCase(), userId = candidate.user_id.toLowerCase();
    const nonce = `${userId}:${clientId}`;
    ensure(!ids.has(id) && !nonces.has(nonce));
    const previous = messages.at(-1);
    if (previous) {
      const order = compareDates(candidate.created_at, previous.created_at);
      ensure(order > 0 || (order === 0 && id > previous.id));
    }
    ids.add(id); nonces.add(nonce);
    messages.push({ id, client_id: clientId, user_id: userId, nickname, body, created_at: candidate.created_at });
  }
  return { room_id: raw.room_id.toLowerCase(), expires_at: raw.expires_at, server_now: raw.server_now, messages };
}

/** Validate only the shape/domain here. Rule violations remain valid in-progress guesses. */
export function normalizeProgress(values: number[], notes: number[][]): { values: number[]; notes: number[][] } {
  if (!Array.isArray(values)) throw new CompetitionInputError('The saved grid is invalid. Reconnect to restore your progress.');
  const size = Math.sqrt(values.length);
  if (!sizes.includes(size) || !Array.isArray(notes) || notes.length !== values.length ||
    Array.from(values).some(value => !whole(value, 0, size)) || Array.from(notes).some((cell, index) =>
      !Array.isArray(cell) || cell.length > size || Array.from(cell).some(value => !whole(value, 1, size)) ||
      new Set(cell).size !== cell.length || (values[index] !== 0 && cell.length > 0))) {
    throw new CompetitionInputError('The saved grid is invalid. Reconnect to restore your progress.');
  }
  return { values: [...values], notes: notes.map(cell => [...cell].sort((a, b) => a - b)) };
}

/** This DTO stays separate from room polling so unfinished players never receive opponents' entries. */
export function parseSpectatorState(raw: unknown, playerId: string, puzzle: PublicPuzzle): SpectatorState {
  ensure(record(raw) && isUuid(playerId));
  const fields = ['room_id', 'player_id', 'values', 'notes', 'updated_at', 'server_now'];
  ensure(Object.keys(raw).every(key => fields.includes(key)) && !secretKeys.some(key => key in raw));
  ensure(isUuid(raw.room_id) && isUuid(raw.player_id) && raw.player_id.toLowerCase() === playerId.toLowerCase());
  ensure(date(raw.updated_at) && date(raw.server_now) && Date.parse(raw.updated_at) <= Date.parse(raw.server_now));
  ensure(record(puzzle) && !secretKeys.some(key => key in puzzle) && sizes.includes(puzzle.size));
  ensure(readPuzzleRules(puzzle, puzzle.size));
  const count = puzzle.size * puzzle.size;
  ensure(Array.isArray(puzzle.givens) && puzzle.givens.length === count && Array.from(puzzle.givens).every(value => whole(value, 0, puzzle.size)));
  ensure(Array.isArray(raw.values) && Array.isArray(raw.notes));
  let progress: ReturnType<typeof normalizeProgress>;
  try { progress = normalizeProgress(raw.values, raw.notes); } catch { throw new RoomDataError(); }
  ensure(progress.values.length === count && puzzle.givens.every((given, index) => given === 0 || progress.values[index] === given));
  ensureProgressRules(puzzle, progress);
  return {
    room_id: raw.room_id.toLowerCase(), player_id: raw.player_id.toLowerCase(),
    ...progress, updated_at: raw.updated_at, server_now: raw.server_now,
  };
}

/** Fail closed if a server response accidentally contains the hidden answer or seed. */
export function parseRoomState(raw: unknown, viewerId?: string): RoomState {
  ensure(record(raw) && record(raw.room) && Array.isArray(raw.players) && date(raw.server_now));
  const source = raw.room;
  const match = parseMatch(raw.match);
  ensure(isUuid(source.id) && isUuid(source.host_id) && typeof source.code === 'string');
  ensure(source.round_id === undefined || isUuid(source.round_id));
  let code: string;
  try { code = normalizeRoomCode(source.code); } catch { throw new RoomDataError(); }
  ensure(source.code === code && sizes.includes(source.size as number) && levels.includes(source.difficulty as Difficulty));
  ensure(source.status === 'lobby' || source.status === 'racing' || source.status === 'finished');
  ensure(date(source.created_at) && (source.starts_at === null || date(source.starts_at)));
  ensure(source.status === 'lobby' ? source.starts_at === null : date(source.starts_at));
  const pausedAt = source.paused_at ?? null, resumesAt = source.resumes_at ?? null;
  const pausedMs = source.paused_ms === undefined ? 0 : source.paused_ms, pauseId = source.pause_id ?? null;
  const pauseVersion = source.pause_version === undefined ? 0 : source.pause_version;
  ensure((pausedAt === null || date(pausedAt)) && (resumesAt === null || date(resumesAt)));
  ensure(whole(pausedMs, 0, Number.MAX_SAFE_INTEGER) && whole(pauseVersion, 0, Number.MAX_SAFE_INTEGER));
  ensure(pauseId === null || isUuid(pauseId));
  if (pausedAt !== null) {
    ensure(source.status === 'racing' && pauseId !== null && pauseVersion > 0 && date(source.starts_at));
    ensure(Date.parse(pausedAt) >= Date.parse(source.starts_at) && Date.parse(pausedAt) <= Date.parse(raw.server_now));
    ensure(resumesAt === null || Date.parse(resumesAt) >= Date.parse(pausedAt));
  } else ensure(resumesAt === null);
  const size = source.size as RoomState['room']['size'];
  const count = size * size;
  const players: RoomPlayer[] = [];
  ensure(raw.players.length >= 1 && raw.players.length <= 8);
  for (const candidate of raw.players) {
    ensure(record(candidate) && isUuid(candidate.user_id) && typeof candidate.nickname === 'string');
    ensure(!['values', 'notes', ...secretKeys].some(key => key in candidate));
    let nickname: string;
    try { nickname = normalizeNickname(candidate.nickname); } catch { throw new RoomDataError(); }
    ensure(nickname === candidate.nickname && !players.some(player => player.user_id === candidate.user_id));
    ensure(typeof candidate.ready === 'boolean' && whole(candidate.progress_count, 0, count) && date(candidate.joined_at));
    ensure(candidate.active === undefined || typeof candidate.active === 'boolean');
    ensure(candidate.is_spectator === undefined || typeof candidate.is_spectator === 'boolean');
    ensure(candidate.is_away === undefined || typeof candidate.is_away === 'boolean');
    ensure(candidate.resume_ready === undefined || typeof candidate.resume_ready === 'boolean');
    ensure((candidate.finished_at === null && candidate.elapsed_ms === null) ||
      (date(candidate.finished_at) && whole(candidate.elapsed_ms, 0, Number.MAX_SAFE_INTEGER)));
    const givenUpAt = candidate.given_up_at === undefined ? null : candidate.given_up_at;
    ensure(givenUpAt === null || (date(givenUpAt) && candidate.finished_at === null && candidate.elapsed_ms === null));
    const isSpectator = candidate.is_spectator ?? false;
    if (isSpectator) {
      ensure((source.status !== 'lobby' || (match?.mode === 'classic' && match.status === 'running')) && candidate.ready === false && (candidate.resume_ready ?? false) === false);
      ensure(candidate.progress_count === 0 && candidate.finished_at === null && givenUpAt === null && candidate.elapsed_ms === null);
    }
    const vote = candidate.grid_vote ?? null;
    let gridVote: GridChoice | null = null;
    if (vote !== null) {
      ensure(source.status === 'lobby' || source.status === 'finished');
      ensure(record(vote) && Object.keys(vote).every(key => key === 'size' || key === 'difficulty'));
      ensure(sizes.includes(vote.size as number) && levels.includes(vote.difficulty as Difficulty));
      gridVote = { size: vote.size as GridChoice['size'], difficulty: vote.difficulty as Difficulty };
    }
    players.push({
      user_id: candidate.user_id, nickname, ready: candidate.ready, active: candidate.active ?? true,
      is_spectator: isSpectator, is_away: candidate.is_away ?? (candidate.active === false),
      resume_ready: candidate.resume_ready ?? false,
      progress_count: candidate.progress_count, finished_at: candidate.finished_at as string | null,
      given_up_at: givenUpAt,
      grid_vote: gridVote,
      elapsed_ms: candidate.elapsed_ms as number | null, joined_at: candidate.joined_at,
    });
  }
  ensure(players.some(player => player.user_id === source.host_id));
  if (viewerId !== undefined) {
    ensure(isUuid(viewerId));
    const viewer = players.find(player => player.user_id.toLowerCase() === viewerId.toLowerCase());
    ensure(viewer);
    ensure(!viewer.is_spectator || raw.self === null);
  }
  const removedSource = raw.removed_results === undefined ? [] : raw.removed_results;
  ensure(Array.isArray(removedSource) && removedSource.length <= 8);
  const removedResults: RoomResult[] = [];
  for (const candidate of removedSource) {
    ensure(record(candidate) && isUuid(candidate.user_id) && typeof candidate.nickname === 'string');
    ensure(Object.keys(candidate).every(key => ['user_id', 'nickname', 'finished_at', 'given_up_at', 'elapsed_ms', 'removed_at'].includes(key)));
    const userId = candidate.user_id.toLowerCase();
    ensure(!players.some(player => player.user_id.toLowerCase() === userId) && !removedResults.some(player => player.user_id === userId));
    let nickname: string;
    try { nickname = normalizeNickname(candidate.nickname); } catch { throw new RoomDataError(); }
    ensure(nickname === candidate.nickname && date(candidate.removed_at) && Date.parse(candidate.removed_at) <= Date.parse(raw.server_now));
    const solved = date(candidate.finished_at) && candidate.given_up_at === null && whole(candidate.elapsed_ms, 0, Number.MAX_SAFE_INTEGER);
    const gaveUp = candidate.finished_at === null && date(candidate.given_up_at) && candidate.elapsed_ms === null;
    ensure(source.status !== 'lobby' && (solved || gaveUp));
    ensure(Date.parse((solved ? candidate.finished_at : candidate.given_up_at) as string) <= Date.parse(candidate.removed_at));
    removedResults.push({
      user_id: userId, nickname, finished_at: candidate.finished_at as string | null,
      given_up_at: candidate.given_up_at as string | null, elapsed_ms: candidate.elapsed_ms as number | null,
      removed_at: candidate.removed_at,
    });
  }
  const hasStarted = source.status !== 'lobby' && date(source.starts_at) && Date.parse(raw.server_now) >= Date.parse(source.starts_at);
  ensure(hasStarted || (raw.puzzle === null && raw.self === null));

  let puzzle: PublicPuzzle | null = null;
  if (raw.puzzle !== null) {
    const board = raw.puzzle;
    ensure(record(board) && !secretKeys.some(key => key in board));
    ensure(typeof board.id === 'string' && board.id.length > 0 && board.id.length <= 256 && !board.id.startsWith('generated-v') && !board.id.startsWith('party-v'));
    ensure(typeof board.title === 'string' && board.title.length > 0 && board.title.length <= 80);
    ensure(typeof board.description === 'string' && board.description.length <= 300);
    ensure(board.size === size && board.difficulty === source.difficulty);
    ensure(Array.isArray(board.givens) && board.givens.length === count && Array.from(board.givens).every(value => whole(value, 0, size)));
    ensure(Array.isArray(board.rightWalls) && board.rightWalls.length === count && Array.from(board.rightWalls).every(value => typeof value === 'boolean'));
    ensure(Array.isArray(board.bottomWalls) && board.bottomWalls.length === count && Array.from(board.bottomWalls).every(value => typeof value === 'boolean'));
    const rules = readPuzzleRules(board, size);
    ensure(rules);
    puzzle = {
      id: board.id, title: board.title, description: board.description, size,
      difficulty: source.difficulty as Difficulty, givens: [...board.givens] as number[],
      rightWalls: [...board.rightWalls] as boolean[], bottomWalls: [...board.bottomWalls] as boolean[],
      ...rules,
    };
    ensure(getConflicts({ ...puzzle, solution: [] }, puzzle.givens).size === 0);
  }

  let self: RoomState['self'] = null;
  if (raw.self !== null) {
    ensure(puzzle && record(raw.self) && Array.isArray(raw.self.values) && Array.isArray(raw.self.notes));
    try { self = normalizeProgress(raw.self.values, raw.self.notes); } catch { throw new RoomDataError(); }
    ensure(self.values.length === count && puzzle.givens.every((value, index) => value === 0 || self!.values[index] === value));
    ensureProgressRules(puzzle, self);
  }
  const previousRound = parsePreviousRound(raw.previous_round, (source.round_id ?? source.id) as string, raw.server_now);
  const party = parseParty(raw.party, raw.party_ballot, match, players, { status: source.status, size, difficulty: source.difficulty as Difficulty });
  if (party && puzzle) {
    ensure(party.prepared && puzzle.partyModifier === party.modifier && (puzzle.notesRule ?? 'normal') === party.notes_rule);
  }
  if (match?.status === 'finished') ensure(source.status === 'finished');
  return {
    room: {
      id: source.id, round_id: (source.round_id ?? source.id) as string, code, host_id: source.host_id, status: source.status, size,
      difficulty: source.difficulty as Difficulty, starts_at: source.starts_at as string | null,
      paused_at: pausedAt, resumes_at: resumesAt, paused_ms: pausedMs, pause_id: pauseId, pause_version: pauseVersion,
      created_at: source.created_at,
    },
    players, removed_results: removedResults, previous_round: previousRound, match, party, puzzle, self, server_now: raw.server_now,
  };
}
