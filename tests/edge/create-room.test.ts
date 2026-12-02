import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRoomHandler, RoomRequestError } from '../../supabase/functions/numora-create-room/handler';
import { generatePuzzle } from '../../src/game/generator';

const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type' };
const request = (body: unknown) => new Request('https://example.test/rooms', { method: 'POST', body: JSON.stringify(body) });

test('creation authenticates, chooses a server seed, and returns only a room code', async () => {
  let created = false;
  const handler = createRoomHandler({
    corsHeaders: headers,
    authenticate: async () => ({ id: 'verified-user' }),
    createRoom: async (id, name, puzzle) => {
      assert.equal(id, 'verified-user');
      assert.equal(name, 'Mira');
      assert.notEqual(puzzle.generation.seed, 'client-controlled-seed');
      assert.ok(puzzle.solution.length);
      created = true;
      return 'ABC234';
    },
  });
  const response = await handler(request({ nickname: ' Mira ', size: 5, difficulty: 'Easy', host_id: 'forged', seed: 'client-controlled-seed' }));
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { code: 'ABC234' });
  assert.equal(created, true);
});

test('unauthenticated callers and invalid settings cannot create or generate a room', async () => {
  let called = false;
  const dependencies = { corsHeaders: headers, createRoom: async () => { called = true; return 'ABC234'; } };
  const noAuth = createRoomHandler({ ...dependencies, authenticate: async () => null });
  assert.equal((await noAuth(request({ nickname: 'Mira', size: 5, difficulty: 'Easy' }))).status, 401);
  const handler = createRoomHandler({ ...dependencies, authenticate: async () => ({ id: 'user' }) });
  for (const body of [{ nickname: 'x', size: 5, difficulty: 'Easy' }, { nickname: 'Mira', size: 11, difficulty: 'Easy' }, { nickname: 'Mira', size: 5, difficulty: 'Unknown' }, null]) {
    assert.equal((await handler(request(body))).status, 400);
  }
  assert.equal(called, false);
  const preflight = await handler(new Request('https://example.test', { method: 'OPTIONS' }));
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal((await handler(new Request('https://example.test'))).status, 405);
});

test('known database errors remain useful, unexpected internals never reach clients', async () => {
  const base = { corsHeaders: headers, authenticate: async () => ({ id: 'user' }), generate: () => generatePuzzle({ size: 5, difficulty: 'Easy', seed: 'server-error-fixture' }) };
  const body = { nickname: 'Mira', size: 5, difficulty: 'Easy' };
  const expected = createRoomHandler({ ...base, createRoom: async () => { throw new RoomRequestError(400, 'You already have too many open rooms.'); } });
  assert.deepEqual(await (await expected(request(body))).json(), { error: 'You already have too many open rooms.' });
  const unexpected = createRoomHandler({ ...base, createRoom: async () => { throw new Error('private-database-detail'); } });
  const response = await unexpected(request(body));
  assert.equal(response.status, 500);
  assert.equal(JSON.stringify(await response.json()).includes('private-database-detail'), false);
});

test('the Edge generator is an exact Deno-import-compatible copy of the versioned source', async () => {
  for (const file of ['engine.ts', 'solver.ts', 'generator.ts', 'party-generator.ts']) {
    const source = await readFile(new URL(`../../src/game/${file}`, import.meta.url), 'utf8');
    const shared = await readFile(new URL(`../../supabase/functions/_shared/${file}`, import.meta.url), 'utf8');
    const normalized = source.replace(/from '(\.\/(?:engine|solver|generator|party-generator))'/g, "from '$1.ts'");
    assert.equal(shared.split('\n').slice(2).join('\n'), normalized);
  }
});

test('large-room requests forward 9×9 and 10×10 settings while keeping boards and answers server-side', async () => {
  const template = generatePuzzle({ size: 5, difficulty: 'Easy', seed: 'large-create-template' });
  for (const size of [9, 10] as const) {
    let generated = 0, committed = 0;
    const handler = createRoomHandler({
      corsHeaders: headers, authenticate: async () => ({ id: 'verified-host' }),
      generate: options => {
        generated++; assert.equal(options.size, size); assert.match(options.seed, /^[a-f0-9-]{36}$/);
        assert.notEqual(options.seed, 'forged-seed');
        return { ...template, size, givens: Array(size * size).fill(0),
          solution: Array.from({length:size*size}, (_, index) => (Math.floor(index / size) + index % size) % size + 1),
          rightWalls: Array(size*size).fill(false), bottomWalls: Array(size*size).fill(false) };
      },
      createRoom: async (host, nickname, board) => {
        committed++; assert.equal(host, 'verified-host'); assert.equal(nickname, 'Large Goose');
        assert.equal(board.size, size); assert.equal(board.solution.length, size * size);
        assert.equal(Math.max(...board.solution), size); return 'LARGE1';
      },
    });
    const response = await handler(request({ nickname: 'Large Goose', size, difficulty: 'Easy', seed: 'forged-seed', puzzle: { solution: [10] } }));
    assert.equal(response.status, 201); assert.deepEqual(await response.json(), { code: 'LARGE1' });
    assert.equal(generated, 1); assert.equal(committed, 1);
  }
});

test('Classic and Party creation send only validated match settings beside a server-generated placeholder', async () => {
  for (const mode of ['classic', 'party'] as const) {
    let committed = false;
    const handler = createRoomHandler({ corsHeaders: {}, authenticate: async () => ({ id: 'verified' }),
      generate: () => ({ id: 'private', size: 5, difficulty: 'Easy' } as never),
      createRoom: async (host, nickname, puzzle, settings) => {
        assert.equal(host, 'verified'); assert.equal(nickname, 'Match Goose'); assert.equal(puzzle.id, 'private');
        assert.deepEqual(settings, { mode, rounds: 5, double_finale: mode === 'party' }); committed = true; return 'MATCH1';
      } });
    const response = await handler(request({ nickname: 'Match Goose', size: 5, difficulty: 'Easy', mode, rounds: 5, double_finale: mode === 'party', points: 500, seed: 'forged' }));
    assert.equal(response.status, 201); assert.deepEqual(await response.json(), { code: 'MATCH1' }); assert.ok(committed);
  }
});

test('unsupported match settings cannot generate or commit a room', async () => {
  let generated = 0;
  const handler = createRoomHandler({ corsHeaders: {}, authenticate: async () => ({ id: 'verified' }),
    generate: () => { generated++; return {} as never; }, createRoom: async () => 'MATCH1' });
  for (const patch of [{ mode: 'ranked' }, { rounds: 4 }, { mode: 'classic', double_finale: true }, { mode: 'party', double_finale: 1 }, { mode: null }]) {
    assert.equal((await handler(request({ nickname: 'Match Goose', size: 5, difficulty: 'Easy', ...patch }))).status, 400);
  }
  assert.equal(generated, 0);
});
