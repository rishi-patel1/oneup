import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const directory = new URL('../../supabase/migrations/', import.meta.url);
const files = readdirSync(directory).filter(name => name.endsWith('.sql')).sort();
const migrations = files.map(name => readFileSync(new URL(name, directory), 'utf8')).join('\n');
const largeMigration = readFileSync(new URL(files.find(name => name.endsWith('_numora_large_grids.sql'))!, directory), 'utf8');
// A trusted SQL fixture tests range, segment and score contracts independently
// of the generator. Generator uniqueness and difficulty have their own tests.
function board(size: number, hasClue = true) {
  const solution = Array.from({ length: size * size }, (_, index) => (Math.floor(index / size) + index % size) % size + 1);
  return { id: `sql-large-${size}`, title: 'Large SQL grid', description: 'Bounded large-board contract fixture.',
    size, difficulty: 'Easy', solution, givens: solution.map((value, index) => hasClue && index === 0 ? value : 0),
    rightWalls: Array(size * size).fill(false), bottomWalls: Array(size * size).fill(false) };
}
type State = { room: { id: string; code: string; round_id: string; size: number; status: string }; players: { user_id: string; progress_count: number; grid_vote: { size: number; difficulty: string } | null }[]; self: { values: number[]; notes: number[][] } | null; previous_round: { size: number } | null };

test('large competition grids accept 9 and 10 without weakening room or board validation', async t => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon;create role authenticated;create role service_role;
      create schema auth;create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid;$$;
      grant usage on schema auth to anon,authenticated,service_role;
      create schema realtime;create table realtime.messages(extension text,topic text);alter table realtime.messages enable row level security;
      create function realtime.topic() returns text language sql stable as $$select current_setting('realtime.topic',true);$$;`);
    await db.exec(migrations);
    const rpc = async <T = State>(name: string, args: unknown[] = [], casts: string[] = []) => {
      const placeholders = args.map((_, index) => `$${index + 1}${casts[index] ?? ''}`).join(',');
      return (await db.query<{ data: T }>(`select ${name}(${placeholders}) as data`, args)).rows[0].data;
    };
    const role = async <T>(name: string, user: string | null, run: () => Promise<T>): Promise<T> => {
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user ?? '']);
      await db.exec(`set role ${name}`); try { return await run(); } finally { await db.exec('reset role'); }
    };
    const user = <T>(id: string, run: () => Promise<T>) => role('authenticated', id, run);
    const fixture = async (size: number, hasClue = true) => {
      const [host, guest, outsider] = Array.from({ length: 3 }, () => randomUUID());
      for (const id of [host, guest, outsider]) await db.query('insert into auth.users values($1)', [id]);
      const puzzle = board(size, hasClue);
      const code = await role('service_role', null, () => rpc<string>('public.numora_create_room', [host, 'Large Goose', JSON.stringify(puzzle)], ['', '', '::jsonb']));
      const read = () => user(host, () => rpc('public.numora_get_room', [code]));
      const state = await read();
      const id = state.room.id, round = state.room.round_id;
      await user(guest, () => rpc('public.numora_join_room', [code, 'Big Otter']));
      return { host, guest, outsider, puzzle, code, id, round, read,
        start: async () => {
          for (const who of [host, guest]) await user(who, () => rpc('public.numora_set_ready', [code, true, round]));
          await user(host, () => rpc('public.numora_start_room', [code, round]));
          await db.query("update public.numora_rooms set starts_at=clock_timestamp()-interval '60 seconds' where id=$1", [id]);
        },
        vote: (who: string, choice: number, token = round) => user(who, () => rpc('public.numora_vote_grid', [code, token, 'lobby', choice, 'Easy'])),
        prepare: (next: ReturnType<typeof board>, phase: string, token = round) => role('service_role', null, () => rpc<string>('public.numora_prepare_room_grid', [host, code, token, phase, JSON.stringify(next)], ['', '', '', '', '::jsonb'])),
      };
    };

    await t.test('validators accept complete large boards and value-ten notes while rejecting malformed data and incomplete finishes', async () => {
      for (const size of [9, 10]) {
        const puzzle = board(size), values = [...puzzle.givens], notes: number[][] = values.map(() => []);
        assert.equal(await rpc<boolean>('numora_private.puzzle_valid', [JSON.stringify(puzzle)], ['::jsonb']), true);
        assert.equal(await rpc<boolean>('numora_private.board_valid', [JSON.stringify(puzzle), puzzle.solution, true], ['::jsonb', '::int[]']), true);
        assert.equal(await rpc<boolean>('numora_private.board_valid', [JSON.stringify(puzzle), values, true], ['::jsonb', '::int[]']), false);
        notes[1] = [size];
        assert.equal(await rpc<boolean>('numora_private.notes_valid', [JSON.stringify(notes), values, size], ['::jsonb', '::int[]']), true);
        notes[1] = [size + 1];
        assert.equal(await rpc<boolean>('numora_private.notes_valid', [JSON.stringify(notes), values, size], ['::jsonb', '::int[]']), false);
        notes[1] = [size, size];
        assert.equal(await rpc<boolean>('numora_private.notes_valid', [JSON.stringify(notes), values, size], ['::jsonb', '::int[]']), false);
        const duplicate = [...puzzle.solution]; duplicate[1] = duplicate[0];
        assert.equal(await rpc<boolean>('numora_private.board_valid', [JSON.stringify(puzzle), duplicate, true], ['::jsonb', '::int[]']), false);
        assert.equal(await rpc<boolean>('numora_private.board_valid', [JSON.stringify(puzzle), puzzle.solution.slice(1), true], ['::jsonb', '::int[]']), false);
        const wrongClue = [...puzzle.solution]; wrongClue[0] = 2;
        assert.equal(await rpc<boolean>('numora_private.board_valid', [JSON.stringify(puzzle), wrongClue, false], ['::jsonb', '::int[]']), false);
        const segmentSize = size === 9 ? 3 : 5;
        const segmented = { ...board(size, false),
          solution: Array.from({ length: size * size }, (_, index) => (Math.floor(index / size) % segmentSize + index % segmentSize) % segmentSize + 1),
          rightWalls: Array.from({ length: size * size }, (_, index) => (index % size + 1) % segmentSize === 0 && index % size < size - 1),
          bottomWalls: Array.from({ length: size * size }, (_, index) => (Math.floor(index / size) + 1) % segmentSize === 0 && Math.floor(index / size) < size - 1) };
        assert.equal(await rpc<boolean>('numora_private.puzzle_valid', [JSON.stringify(segmented)], ['::jsonb']), true);
        const outOfSegmentRange = [...segmented.solution]; outOfSegmentRange[0] = size;
        assert.equal(await rpc<boolean>('numora_private.board_valid', [JSON.stringify(segmented), outOfSegmentRange, true], ['::jsonb', '::int[]']), false);
        // Rule conflicts stay saveable while solving; the client displays crosses.
        assert.equal(await rpc<boolean>('numora_private.board_valid', [JSON.stringify(segmented), outOfSegmentRange, false], ['::jsonb', '::int[]']), true);
      }
      for (const size of [4, 11]) assert.equal(await rpc<boolean>('numora_private.puzzle_valid', [JSON.stringify(board(size))], ['::jsonb']), false);
    });

    await t.test('large races persist full arrays, notes and more than 64 filled cells, then archive and resize without losing results', async () => {
      for (const size of [9, 10]) {
        const f = await fixture(size); await f.start();
        const notes: number[][] = f.puzzle.givens.map(() => []); notes[1] = [size];
        let state = await user(f.host, () => rpc('public.numora_save_progress', [f.code, f.puzzle.givens, JSON.stringify(notes), f.round, 0], ['', '::int[]', '::jsonb']));
        assert.equal(state.self!.values.length, size * size); assert.deepEqual(state.self!.notes[1], [size]);
        const empty = f.puzzle.givens.map(() => []);
        state = await user(f.host, () => rpc('public.numora_save_progress', [f.code, f.puzzle.solution, JSON.stringify(empty), f.round, 0], ['', '::int[]', '::jsonb']));
        assert.equal(state.players.find(p => p.user_id === f.host)!.progress_count, size * size - 1);
        await user(f.host, () => rpc('public.numora_submit_solution', [f.code, f.puzzle.solution, JSON.stringify(empty), f.round, 0], ['', '::int[]', '::jsonb']));
        await user(f.guest, () => rpc('public.numora_give_up_room', [f.code, f.round]));
        assert.equal((await f.read()).room.status, 'finished');
        const next = board(size === 9 ? 10 : 9); await f.prepare(next, 'finished'); state = await f.read();
        assert.equal(state.room.status, 'lobby'); assert.equal(state.room.size, next.size); assert.notEqual(state.room.round_id, f.round);
        assert.equal(state.previous_round!.size, size);
        const progress = (await db.query<{ values: number[]; notes: number[][] }>('select values,notes from numora_private.progress where room_id=$1', [f.id])).rows;
        assert.ok(progress.every(p => p.values.length === next.size ** 2 && p.notes.length === next.size ** 2));
        await assert.rejects(user(f.host, () => rpc('public.numora_save_progress', [f.code, f.puzzle.solution, JSON.stringify(empty), f.round, 0], ['', '::int[]', '::jsonb'])), /round has changed/);
        await db.exec(largeMigration); assert.equal((await f.read()).room.size, next.size);
      }
      const full = await fixture(10, false); await full.start();
      const state = await user(full.host, () => rpc('public.numora_save_progress', [full.code, full.puzzle.solution, JSON.stringify(full.puzzle.givens.map(() => [])), full.round, 0], ['', '::int[]', '::jsonb']));
      assert.equal(state.players.find(p => p.user_id === full.host)!.progress_count, 100);
    });

    await t.test('9 and 10 votes stay advisory, enforce membership and round identity, and permit only the trusted host path to apply', async () => {
      const f = await fixture(5);
      for (const size of [9, 10]) {
        const state = await f.vote(f.guest, size);
        assert.deepEqual(state.players.find(p => p.user_id === f.guest)!.grid_vote, { size, difficulty: 'Easy' });
        assert.equal(state.room.size, 5);
      }
      for (const size of [4, 11]) await assert.rejects(f.vote(f.host, size), /grid size from 5 to 10/);
      await assert.rejects(f.vote(f.outsider, 10), /Join this room/);
      await assert.rejects(f.vote(f.host, 10, randomUUID()), /round has changed/);
      await assert.rejects(user(f.guest, () => rpc('public.numora_prepare_room_grid', [f.host, f.code, f.round, 'lobby', JSON.stringify(board(10))], ['', '', '', '', '::jsonb'])), /permission denied/);
      await f.prepare(board(10), 'lobby'); assert.equal((await f.read()).room.size, 10);
      for (const who of ['anon', 'authenticated']) await assert.rejects(role(who, f.host, () => rpc('public.numora_create_room', [f.host, 'Forged Goose', JSON.stringify(board(10))], ['', '', '::jsonb'])), /permission denied/);
    });

    await t.test('database constraints stop unsupported dimensions and progress while daily remains 6×6 only', async () => {
      const f = await fixture(10);
      await assert.rejects(db.query('update public.numora_rooms set size=11 where id=$1', [f.id]), /numora_rooms_size_check/);
      await assert.rejects(db.query('update public.numora_players set progress_count=101 where room_id=$1', [f.id]), /numora_players_progress_count_check/);
      const today = await rpc<string>('numora_private.daily_day', [new Date().toISOString()], ['::timestamptz']);
      for (const size of [9, 10]) await assert.rejects(role('service_role', null, () => rpc('public.numora_ensure_daily', [today, JSON.stringify(board(size))], ['', '::jsonb'])), /valid 6 by 6 Medium/);
    });
  } finally { await db.close(); }
});
