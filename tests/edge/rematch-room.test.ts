import assert from 'node:assert/strict';
import test from 'node:test';
import { createRematchHandler, RematchRequestError } from '../../supabase/functions/numora-rematch-room/handler';
import { generatePuzzle } from '../../src/game/generator';

const HOST = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const ROUND = '00000000-0000-4000-8000-000000000003';
const NEXT = '00000000-0000-4000-8000-000000000004';
const CODE = 'ABC234';
const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type' };
const request = (body: unknown = { code: CODE, round_id: ROUND }) => new Request('https://example.test/rematch', { method: 'POST', body: JSON.stringify(body) });
const state = () => ({ room: { code: CODE, host_id: HOST, round_id: ROUND, status: 'finished', size: 5, difficulty: 'Easy' } });
const fixture = generatePuzzle({ size: 5, difficulty: 'Easy', seed: 'rematch-handler-tests' });
const base = () => ({
  corsHeaders: headers,
  authenticate: async () => ({ id: HOST, token: 'verified-token' }),
  getRoom: async () => state(),
  prepareGrid: async () => CODE,
  generate: () => fixture,
});

test('rematch verifies scoped host/current round before choosing a new server puzzle and returns only the same code', async () => {
  let generated = false, committed = false;
  const handler = createRematchHandler({
    ...base(),
    getRoom: async (token, code) => {
      assert.equal(token, 'verified-token');
      assert.equal(code, CODE);
      assert.equal(generated, false);
      return state();
    },
    generate: options => {
      generated = true;
      assert.equal(options.size, 5);
      assert.equal(options.difficulty, 'Easy');
      assert.match(options.seed, /^[a-f0-9-]{36}$/);
      assert.notEqual(options.seed, 'forged-seed');
      return fixture;
    },
    prepareGrid: async (id, code, round, phase, puzzle) => {
      assert.equal(generated, true);
      assert.equal(id, HOST);
      assert.equal(code, CODE);
      assert.equal(round, ROUND);
      assert.equal(phase, 'finished');
      assert.equal(puzzle, fixture);
      assert.ok(puzzle.solution.length);
      committed = true;
      return CODE;
    },
  });
  const response = await handler(request({ code: ' abc234 ', round_id: ROUND.toUpperCase(), host_id: OTHER, puzzle: { solution: [1] }, seed: 'forged-seed', elapsed_ms: 0 }));
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { code: CODE });
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(committed, true);
});

test('rematch rejects missing auth, malformed routing, nonhosts, stale rounds, and unfinished races before generation', async () => {
  let generated = 0, committed = 0, queried = 0;
  const dependencies = {
    ...base(),
    generate: () => { generated++; return fixture; },
    prepareGrid: async () => { committed++; return CODE; },
    getRoom: async () => { queried++; return state(); },
  };
  const noAuth = createRematchHandler({ ...dependencies, authenticate: async () => null });
  assert.equal((await noAuth(request())).status, 401);
  const valid = createRematchHandler(dependencies);
  for (const body of [null, [], { code: 'SHORT', round_id: ROUND }, { code: CODE, round_id: 'bad' }, { code: CODE }]) {
    assert.equal((await valid(request(body))).status, 400);
  }
  assert.equal(queried, 0);
  const notHost = createRematchHandler({ ...dependencies, authenticate: async () => ({ id: OTHER, token: 'other-token' }) });
  assert.equal((await notHost(request({ code: CODE, round_id: ROUND, host_id: HOST }))).status, 403);
  const stale = createRematchHandler({ ...dependencies, getRoom: async () => ({ room: { ...state().room, round_id: NEXT } }) });
  assert.equal((await stale(request())).status, 409);
  for (const status of ['racing', 'lobby']) {
    const unfinished = createRematchHandler({ ...dependencies, getRoom: async () => ({ room: { ...state().room, status } }) });
    assert.equal((await unfinished(request())).status, 409);
  }
  assert.equal(generated, 0);
  assert.equal(committed, 0);
});

test('host-selected settings replace a lobby or prepare a new finished-round grid without trusting puzzle or seed claims', async () => {
  const hard = generatePuzzle({ size: 8, difficulty: 'Hard', seed: 'host-choice-eight' });
  for (const phase of ['lobby', 'finished'] as const) {
    let committed = false;
    const handler = createRematchHandler({
      ...base(),
      getRoom: async () => ({ room: { ...state().room, status: phase } }),
      generate: options => {
        assert.equal(options.size, 8); assert.equal(options.difficulty, 'Hard');
        assert.notEqual(options.seed, 'client-seed'); return hard;
      },
      prepareGrid: async (id, code, round, currentPhase, puzzle) => {
        assert.equal(id, HOST); assert.equal(code, CODE); assert.equal(round, ROUND);
        assert.equal(currentPhase, phase); assert.equal(puzzle, hard); committed = true; return CODE;
      },
    });
    const response = await handler(request({ code: CODE, round_id: ROUND, phase, size: 8, difficulty: 'Hard', seed: 'client-seed', puzzle: fixture, host_id: OTHER }));
    assert.equal(response.status, 201); assert.deepEqual(await response.json(), { code: CODE }); assert.ok(committed);
  }
});

test('invalid grid settings and stale voting phases cannot generate or replace a board', async () => {
  let generated = 0, committed = 0, queried = 0;
  const dependencies = {
    ...base(), getRoom: async () => { queried++; return state(); },
    generate: () => { generated++; return fixture; },
    prepareGrid: async () => { committed++; return CODE; },
  };
  const handler = createRematchHandler(dependencies);
  for (const settings of [
    { phase: 'racing' }, { phase: null }, { size: 4 }, { size: 11 }, { size: '5' }, { size: 5.5 },
    { size: null }, { difficulty: null }, { difficulty: 'Expert' },
  ]) assert.equal((await handler(request({ code: CODE, round_id: ROUND, ...settings }))).status, 400);
  assert.equal(queried, 0);
  assert.equal((await handler(request({ code: CODE, round_id: ROUND, phase: 'lobby' }))).status, 409);
  const racing = createRematchHandler({ ...dependencies, getRoom: async () => ({ room: { ...state().room, status: 'racing' } }) });
  for (const phase of ['lobby', 'finished']) assert.equal((await racing(request({ code: CODE, round_id: ROUND, phase }))).status, 409);
  const nonHost = createRematchHandler({ ...dependencies, authenticate: async () => ({ id: OTHER, token: 'other' }) });
  assert.equal((await nonHost(request({ code: CODE, round_id: ROUND, phase: 'finished', size: 8, difficulty: 'Hard' }))).status, 403);
  assert.equal(generated, 0); assert.equal(committed, 0);
});

test('rematch bounds the request and handles preflight/unsupported methods without authentication', async () => {
  let authenticated = false;
  const handler = createRematchHandler({ ...base(), authenticate: async () => { authenticated = true; return { id: HOST, token: 'token' }; } });
  const preflight = await handler(new Request('https://example.test/rematch', { method: 'OPTIONS' }));
  assert.equal(preflight.status, 200);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal((await handler(new Request('https://example.test/rematch'))).status, 405);
  assert.equal(authenticated, false);
  assert.equal((await handler(new Request('https://example.test/rematch', { method: 'POST', body: 'x'.repeat(4097) }))).status, 413);
  assert.equal((await handler(new Request('https://example.test/rematch', { method: 'POST', body: '{' }))).status, 400);
});

test('rematch validates server context and never returns private internals on failure', async () => {
  let generated = false;
  for (const context of [null, {}, { room: null }, { room: { ...state().room, code: 'DIFFER' } }, { room: { ...state().room, size: 11 } }, { room: { ...state().room, round_id: 'private-bad-value' } }]) {
    const handler = createRematchHandler({ ...base(), getRoom: async () => context, generate: () => { generated = true; return fixture; } });
    const response = await handler(request());
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'The next round could not be prepared. Please try again.' });
  }
  assert.equal(generated, false);
  const unexpected = createRematchHandler({ ...base(), prepareGrid: async () => { throw new Error('secret-db-token-and-solution'); } });
  const failed = await unexpected(request());
  assert.equal(failed.status, 500);
  assert.equal(JSON.stringify(await failed.json()).includes('secret-db-token-and-solution'), false);
  const wrongCode = createRematchHandler({ ...base(), prepareGrid: async () => 'BAD234' });
  assert.equal((await wrongCode(request())).status, 500);
});

test('database conflicts and bounded generation failures are retryable without retrying the reset', async () => {
  let calls = 0;
  const conflict = createRematchHandler({ ...base(), prepareGrid: async () => {
    calls++;
    throw new RematchRequestError(409, 'The room has already moved to another round. Reconnect to continue.');
  } });
  const response = await conflict(request());
  assert.equal(response.status, 409);
  assert.equal(calls, 1);
  assert.deepEqual(await response.json(), { error: 'The room has already moved to another round. Reconnect to continue.' });
  const exhausted = createRematchHandler({ ...base(), generate: () => { throw new Error('Could not generate within the search budget'); } });
  assert.equal((await exhausted(request())).status, 503);
});

test('large grids can be chosen from either setup phase and retained for legacy rematches', async () => {
  for (const size of [9, 10] as const) {
    for (const phase of ['lobby', 'finished'] as const) {
      let generated = 0, committed = 0;
      const handler = createRematchHandler({
        ...base(), getRoom: async () => ({ room: { ...state().room, size, status: phase } }),
        generate: options => {
          generated++; assert.equal(options.size, size); assert.match(options.seed, /^[a-f0-9-]{36}$/);
          return { ...fixture, size, givens: Array(size * size).fill(0),
            solution: Array.from({length:size*size}, (_, index) => (Math.floor(index / size) + index % size) % size + 1),
            rightWalls: Array(size*size).fill(false), bottomWalls: Array(size*size).fill(false) };
        },
        prepareGrid: async (host, code, round, actualPhase, board) => {
          committed++; assert.equal(host, HOST); assert.equal(code, CODE); assert.equal(round, ROUND);
          assert.equal(actualPhase, phase); assert.equal(board.size, size); assert.equal(board.solution.length, size * size); return CODE;
        },
      });
      const body = phase === 'finished' ? { code: CODE, round_id: ROUND } : { code: CODE, round_id: ROUND, phase, size, difficulty: 'Easy' };
      const response = await handler(request(body));
      assert.equal(response.status, 201); assert.deepEqual(await response.json(), { code: CODE });
      assert.equal(generated, 1); assert.equal(committed, 1);
    }
  }
});

const partyRoom = () => ({ ...state(), room: { ...state().room, status: 'lobby' }, match: { mode: 'party', status: 'setup' } });

test('Party generation follows the authenticated majority context, never client challenge claims', async () => {
  let generated = 0, prepared = 0;
  const handler = createRematchHandler({ ...base(), getRoom: async () => partyRoom(),
    getPartyContext: async (token, code, round) => {
      assert.equal(token, 'verified-token'); assert.equal(code, CODE); assert.equal(round, ROUND);
      return { version: 4, selection: 'choose', modifier: 'blackout', notes_rule: 'single' };
    },
    generateParty: options => { generated++; assert.equal(options.modifier, 'blackout'); assert.equal(options.notesRule, 'single'); assert.notEqual(options.seed, 'client-seed'); return fixture; },
    prepareGrid: async (_id, _code, _round, phase, board, settings) => {
      prepared++; assert.equal(phase, 'lobby'); assert.equal(board, fixture);
      assert.deepEqual(settings, { matchMode: 'party', partyVersion: 4, newMatch: false }); return CODE;
    } });
  const response = await handler(request({ code: CODE, round_id: ROUND, phase: 'lobby', party_version: 4, modifier: 'forged', notes_rule: 'forged', seed: 'client-seed' }));
  assert.equal(response.status, 201); assert.deepEqual(await response.json(), { code: CODE }); assert.equal(generated, 1); assert.equal(prepared, 1);
});

test('a unified ballot generates the complete winning setup instead of independently requested grid settings', async () => {
  let prepared = false;
  const handler = createRematchHandler({ ...base(), getRoom: async () => partyRoom(),
    getPartyContext: async () => ({ ballot_version: 2, version: 8, selection: 'choose', size: 9, difficulty: 'Hard', modifier: 'sums', notes_rule: 'single' }),
    generateParty: options => {
      assert.equal(options.size, 9); assert.equal(options.difficulty, 'Hard');
      assert.equal(options.modifier, 'sums'); assert.equal(options.notesRule, 'single'); return fixture;
    },
    prepareGrid: async (_id, _code, _round, phase, _board, settings) => {
      assert.equal(phase, 'lobby'); assert.equal(settings?.partyVersion, 8); prepared = true; return CODE;
    } });
  const response = await handler(request({ code: CODE, round_id: ROUND, phase: 'lobby', party_version: 8, size: 5, difficulty: 'Easy', modifier: 'blackout', notes_rule: 'normal' }));
  assert.equal(response.status, 201); assert.deepEqual(await response.json(), { code: CODE }); assert.equal(prepared, true);
});

test('unified Mystery selects size, difficulty, modifier and notes on the server after freshness checks', async () => {
  for (const size of [5, 10] as const) {
    let picked = 0, generated = 0;
    const difficulty = size === 5 ? 'Easy' : 'Hard';
    const notesRule = size === 5 ? 'none' : 'single';
    const handler = createRematchHandler({ ...base(), getRoom: async () => partyRoom(),
      getPartyContext: async () => ({ ballot_version: 2, version: 9, selection: 'mystery', size: null, difficulty: null, modifier: null, notes_rule: null }),
      chooseMysterySize: () => { picked++; return size; }, chooseMysteryDifficulty: () => difficulty,
      chooseMystery: () => 'rising', chooseMysteryNotes: () => notesRule,
      generateParty: options => {
        generated++; assert.equal(options.size, size); assert.equal(options.difficulty, difficulty);
        assert.equal(options.modifier, 'rising'); assert.equal(options.notesRule, notesRule); return fixture;
      } });
    const body = { code: CODE, round_id: ROUND, phase: 'lobby', size: 7, difficulty: 'Medium', modifier: 'sums', notes_rule: 'normal' };
    assert.equal((await handler(request({ ...body, party_version: 8 }))).status, 409);
    assert.equal(picked, 0); assert.equal(generated, 0);
    const response = await handler(request({ ...body, party_version: 9 }));
    assert.equal(response.status, 201); assert.deepEqual(await response.json(), { code: CODE });
    assert.equal(picked, 1); assert.equal(generated, 1);
  }
});

test('malformed unified winners and disclosed Mystery settings fail before generation', async () => {
  const winner = { ballot_version: 2, version: 1, selection: 'choose', size: 6, difficulty: 'Medium', modifier: 'blackout', notes_rule: 'normal' };
  const mystery = { ...winner, selection: 'mystery', size: null, difficulty: null, modifier: null, notes_rule: null };
  let generated = 0;
  for (const context of [
    { ...winner, ballot_version: 3 }, { ...winner, size: 11 }, { ...winner, size: 5.5 },
    { ...winner, difficulty: null }, { ...winner, notes_rule: null },
    { ...mystery, size: 10 }, { ...mystery, difficulty: 'Hard' }, { ...mystery, modifier: 'sums' }, { ...mystery, notes_rule: 'normal' },
  ]) {
    const handler = createRematchHandler({ ...base(), getRoom: async () => partyRoom(), getPartyContext: async () => context,
      generateParty: () => { generated++; return fixture; } });
    const response = await handler(request({ code: CODE, round_id: ROUND, phase: 'lobby', party_version: 1 }));
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'The next round could not be prepared. Please try again.' });
  }
  assert.equal(generated, 0);
});

test('Mystery uses a server pick from the actual modifier pool and a stale ballot cannot prepare anything', async () => {
  let generated = 0, prepared = 0;
  const dependencies = { ...base(), getRoom: async () => partyRoom(),
    getPartyContext: async () => ({ version: 5, selection: 'mystery', modifier: null, notes_rule: 'none' }),
    chooseMystery: () => 'rising' as const,
    generateParty: (options: { modifier: string; notesRule?: string }) => { generated++; assert.equal(options.modifier, 'rising'); assert.equal(options.notesRule, 'none'); return fixture; },
    prepareGrid: async () => { prepared++; return CODE; } };
  const handler = createRematchHandler(dependencies);
  for (const party_version of [undefined, 4]) assert.equal((await handler(request({ code: CODE, round_id: ROUND, phase: 'lobby', party_version }))).status, 409);
  assert.equal(generated, 0); assert.equal(prepared, 0);
  assert.equal((await handler(request({ code: CODE, round_id: ROUND, phase: 'lobby', party_version: 5, modifier: 'blackout' }))).status, 201);
  assert.equal(generated, 1); assert.equal(prepared, 1);
});

test('a finished match needs an explicit rematch while intermediate and Party-next rounds use plain placeholders', async () => {
  let generated = 0, prepared = 0;
  for (const mode of ['classic', 'party'] as const) {
    const handler = createRematchHandler({ ...base(), getRoom: async () => ({ ...state(), match: { mode, status: 'finished' } }),
      generate: () => { generated++; return fixture; },
      getPartyContext: async () => { throw new Error('Must not query retired ballots.'); },
      prepareGrid: async (_id, _code, _round, phase, board, settings) => { prepared++; assert.equal(phase, 'finished'); assert.equal(board, fixture); assert.deepEqual(settings, { matchMode: mode, partyVersion: null, newMatch: true }); return CODE; } });
    assert.equal((await handler(request())).status, 409);
    assert.equal((await handler(request({ code: CODE, round_id: ROUND, new_match: true }))).status, 201);
  }
  assert.equal(generated, 2); assert.equal(prepared, 2);
  const running = createRematchHandler({ ...base(), getRoom: async () => ({ ...state(), match: { mode: 'party', status: 'running' } }),
    getPartyContext: async () => { throw new Error('No old ballots.'); }, prepareGrid: async (_id, _code, _round, _phase, _board, settings) => { assert.deepEqual(settings, { matchMode: 'party', partyVersion: null, newMatch: false }); return CODE; } });
  assert.equal((await running(request())).status, 201);
  assert.equal((await running(request({ code: CODE, round_id: ROUND, new_match: true }))).status, 409);
});

test('untrusted Party context or malformed match extensions cannot leak internals or start generation', async () => {
  let generated = 0;
  const dependencies = { ...base(), getRoom: async () => partyRoom(), generateParty: () => { generated++; return fixture; } };
  for (const context of [null, {}, { version: -1, selection: 'choose', modifier: 'blackout', notes_rule: 'normal' }, { version: 1, selection: 'choose', modifier: 'fog', notes_rule: 'normal' }, { version: 1, selection: 'mystery', modifier: null, notes_rule: 'forged' }]) {
    const handler = createRematchHandler({ ...dependencies, getPartyContext: async () => context });
    const response = await handler(request({ code: CODE, round_id: ROUND, phase: 'lobby', party_version: 1 }));
    assert.equal(response.status, 500); assert.deepEqual(await response.json(), { error: 'The next round could not be prepared. Please try again.' });
  }
  const handler = createRematchHandler({ ...dependencies, getPartyContext: async () => ({ version: 1, selection: 'choose', modifier: 'blackout', notes_rule: 'normal' }) });
  for (const patch of [{ party_version: -1 }, { party_version: '1' }, { new_match: 'yes' }]) assert.equal((await handler(request({ code: CODE, round_id: ROUND, phase: 'lobby', ...patch }))).status, 400);
  assert.equal(generated, 0);
});
