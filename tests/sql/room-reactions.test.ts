import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { generatePuzzle } from '../../src/game/generator';

const directory = new URL('../../supabase/migrations/', import.meta.url);
const files = readdirSync(directory).filter(name => name.endsWith('.sql')).sort();
const migrations = files.map(name => readFileSync(new URL(name, directory), 'utf8')).join('\n');
const migration = readFileSync(new URL(files.find(name => name.endsWith('_numora_room_reactions.sql'))!, directory), 'utf8');
const board = generatePuzzle({ size: 5, difficulty: 'Easy', seed: 'room-reaction-contract' });
type State = { room: { id: string; code: string; round_id: string; pause_version: number; status: string }; players: { user_id: string; is_spectator: boolean }[] };
type Reaction = { id: string; client_id: string; user_id: string; nickname: string; target_id: string; target_nickname: string; kind: string; created_at: string; expires_at: string };
type Feed = { room_id: string; round_id: string; server_now: string; next_allowed_at: string | null; reactions: Reaction[] };
const expired = /This room has expired\. Create or join another room\./;

test('room reactions are server-authorized, temporary, scoped to one round and unable to change play', async t => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon;create role authenticated;create role service_role;
      create schema auth;create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid;$$;
      grant usage on schema auth to anon,authenticated,service_role;
      create schema realtime;create table realtime.messages(extension text,topic text);alter table realtime.messages enable row level security;
      create function realtime.topic() returns text language sql stable as $$select current_setting('realtime.topic',true);$$;
      create table realtime.reaction_notifications(payload jsonb,event text,topic text,private boolean);
      create function realtime.send(jsonb,text,text,boolean) returns void language sql as $$insert into realtime.reaction_notifications values($1,$2,$3,$4);$$;`);
    await db.exec(migrations);
    const asRole = async <T>(role: string, id: string | null, work: () => Promise<T>): Promise<T> => {
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id ?? '']); await db.exec(`set role ${role}`);
      try { return await work(); } finally { await db.exec('reset role'); }
    };
    const user = <T>(id: string, work: () => Promise<T>) => asRole('authenticated', id, work);
    const rpc = async <T = State>(name: string, args: unknown[] = [], casts: string[] = []) => {
      const placeholders = args.map((_, i) => `$${i + 1}${casts[i] ?? ''}`).join(',');
      return (await db.query<{ data: T }>(`select ${name}(${placeholders}) as data`, args)).rows[0].data;
    };
    const fixture = async (started = true) => {
      const [host, guest, late, outsider] = Array.from({ length: 4 }, () => randomUUID());
      for (const id of [host, guest, late, outsider]) await db.query('insert into auth.users values($1)', [id]);
      const code = await asRole('service_role', null, () => rpc<string>('public.numora_create_room', [host, 'Hungry Goose', JSON.stringify(board)], ['', '', '::jsonb']));
      const state = await user(host, () => rpc('public.numora_get_room', [code]));
      const id = state.room.id, round = state.room.round_id;
      const f = {
        host, guest, late, outsider, code, id, round,
        join: (who: string, name: string) => user(who, () => rpc('public.numora_join_room', [code, name])),
        read: (who = host, roundId = round) => user(who, () => rpc<Feed>('public.numora_get_room_reactions', [code, id, roundId])),
        send: (kind = 'snail', who = late, target = host, nonce = randomUUID(), roundId = round) => user(who, () => rpc<Feed>('public.numora_send_room_reaction', [code, id, roundId, nonce, target, kind])),
        start: async () => {
          for (const who of [host, guest]) await user(who, () => rpc('public.numora_set_ready', [code, true, round]));
          await user(host, () => rpc('public.numora_start_room', [code, round]));
          await db.query("update public.numora_rooms set starts_at=clock_timestamp()-interval '60 seconds' where id=$1", [id]);
        },
        ageReactions: (seconds = 7) => db.query("update numora_private.room_reactions set created_at=created_at-make_interval(secs=>$2),expires_at=expires_at-make_interval(secs=>$2) where room_id=$1", [id, seconds]),
        leave: (who: string) => user(who, () => rpc('public.numora_leave_room', [code, round])),
        giveUp: (who: string) => user(who, () => rpc('public.numora_give_up_room', [code, round])),
        finish: (who: string) => user(who, () => rpc('public.numora_submit_solution', [code, board.solution, board.solution.map(() => []), round, 0])),
      };
      await f.join(guest, 'Sleepy Stonebreaker');
      if (started) { await f.start(); await f.join(late, 'Angry Goose'); }
      return f;
    };

    await t.test('only active, current-room members can read or send; all private storage and helper ACLs deny clients', async () => {
      const f = await fixture();
      for (const [role, who] of [['anon', null], ['authenticated', null], ['authenticated', f.outsider], ['service_role', null]] as const) {
        await assert.rejects(asRole(role, who, () => rpc('public.numora_get_room_reactions', [f.code, f.id, f.round])), /permission denied|Sign in|Join this room/);
        await assert.rejects(asRole(role, who, () => rpc('public.numora_send_room_reaction', [f.code, f.id, f.round, randomUUID(), f.host, 'snail'])), /permission denied|Sign in|Join this room/);
      }
      for (const role of ['anon', 'authenticated', 'service_role']) {
        await assert.rejects(asRole(role, f.host, () => db.query('select * from numora_private.room_reactions')), /permission denied/);
        for (const [fn, args] of [['numora_private.room_reactions_snapshot', [f.id, f.round, f.host]], ['numora_private.lock_reaction_room', [f.code, f.id, f.round]], ['numora_private.cleanup_room_reactions', []]] as const)
          await assert.rejects(asRole(role, f.host, () => rpc(fn, [...args])), /permission denied/);
      }
      const rls = (await db.query<{ enabled: boolean }>("select relrowsecurity as enabled from pg_class where oid='numora_private.room_reactions'::regclass")).rows[0];
      assert.equal(rls.enabled, true);
      await assert.rejects(user(f.host, () => rpc('public.numora_get_room_reactions', [f.code, randomUUID(), f.round])), expired);
      await assert.rejects(user(f.late, () => rpc('public.numora_send_room_reaction', [f.code, randomUUID(), f.round, randomUUID(), f.host, 'hype'])), expired);
      await assert.rejects(f.read(f.host, randomUUID()), /round has changed/);
      await assert.rejects(f.send('snail', f.late, f.host, randomUUID(), randomUUID()), /round has changed/);
      await f.send(); await f.leave(f.late);
      await assert.rejects(f.read(f.late), /Join this room/); await assert.rejects(f.send(), /Join this room/);
      await f.join(f.late, 'Ignored rename');
      await db.query("update public.numora_players set last_seen_at=clock_timestamp()-interval '61 seconds' where room_id=$1 and user_id=$2", [f.id, f.late]);
      await user(f.host, () => rpc('public.numora_kick_player', [f.code, f.late, f.round]));
      await assert.rejects(f.read(f.late), /You were removed/); await assert.rejects(f.send(), /You were removed/);
    });

    await t.test('ongoing players cannot react but late spectators, valid finishers and given-up players can', async () => {
      const f = await fixture();
      await assert.rejects(f.send('snail', f.host, f.guest), /Finish or give up/);
      await assert.rejects(f.send('snail', f.guest, f.host), /Finish or give up/);
      assert.equal((await f.send()).reactions[0].user_id, f.late);
      await f.finish(f.host);
      assert.equal((await f.send('hype', f.host, f.guest)).reactions.at(-1)?.nickname, 'Hungry Goose');
      const g = await fixture(); await g.giveUp(g.host);
      assert.equal((await g.send('popcorn', g.host, g.guest)).reactions[0].kind, 'popcorn');
    });

    await t.test('the target must be a different active player who is still solving this room', async () => {
      const f = await fixture();
      for (const target of [f.late, f.outsider, randomUUID()]) await assert.rejects(f.send('tea', f.late, target), /another player who is still solving/);
      await f.leave(f.guest); await assert.rejects(f.send('tea', f.late, f.guest), /another player who is still solving/);
      await f.join(f.guest, 'Ignored rename'); await f.finish(f.guest);
      await assert.rejects(f.send('tea', f.late, f.guest), /another player who is still solving/);
      const g = await fixture(); await g.giveUp(g.guest);
      await assert.rejects(g.send('tea', g.late, g.guest), /another player who is still solving/);
      const h = await fixture(); await h.join(h.outsider, 'Another Watcher');
      await assert.rejects(h.send('tea', h.late, h.outsider), /another player who is still solving/);
    });

    await t.test('lobby, start countdown, shared pause and resume countdown all reject new reactions', async () => {
      const f = await fixture(false);
      assert.deepEqual((await f.read()).reactions, []);
      await assert.rejects(f.send('snail', f.host, f.guest), /after this race starts/);
      await f.start(); await f.join(f.late, 'Watching Goose');
      await db.query("update public.numora_rooms set starts_at=clock_timestamp()+interval '3 seconds' where id=$1", [f.id]);
      await assert.rejects(f.send(), /after this race starts/);
      await db.query("update public.numora_rooms set starts_at=clock_timestamp()-interval '1 minute' where id=$1", [f.id]);
      await user(f.host, () => rpc('public.numora_pause_room', [f.code, f.round, 0]));
      await assert.rejects(f.send(), /paused until everyone resumes/);
      await db.query("update public.numora_rooms set resumes_at=clock_timestamp()+interval '3 seconds' where id=$1", [f.id]);
      await assert.rejects(f.send(), /paused until everyone resumes/);
      await db.query('update public.numora_rooms set paused_at=null,resumes_at=null,pause_id=null where id=$1', [f.id]);
      await f.giveUp(f.host); await f.giveUp(f.guest);
      await assert.rejects(f.send(), /after this race starts/);
    });

    await t.test('server derives names and identity, emits metadata only, and exposes no puzzle or progress', async () => {
      const f = await fixture(), nonce = randomUUID();
      await db.exec('truncate realtime.reaction_notifications');
      const feed = await f.send('goose', f.late, f.host, nonce);
      assert.equal(feed.room_id, f.id); assert.equal(feed.round_id, f.round);
      const reaction = feed.reactions[0];
      assert.deepEqual(Object.keys(reaction).sort(), ['id', 'client_id', 'user_id', 'nickname', 'target_id', 'target_nickname', 'kind', 'created_at', 'expires_at'].sort());
      assert.equal(reaction.nickname, 'Angry Goose'); assert.equal(reaction.user_id, f.late);
      assert.equal(reaction.target_id, f.host); assert.equal(reaction.target_nickname, 'Hungry Goose'); assert.equal(reaction.client_id, nonce);
      assert.notEqual(reaction.id, nonce); assert.equal(Date.parse(reaction.expires_at) - Date.parse(reaction.created_at), 6000);
      assert.equal(Date.parse(feed.next_allowed_at!) - Date.parse(reaction.created_at), 4000);
      assert.ok(Date.parse(reaction.created_at) <= Date.parse(feed.server_now));
      assert.equal(/solution|givens|values|notes|seed/.test(JSON.stringify(feed)), false);
      assert.deepEqual((await db.query('select * from realtime.reaction_notifications')).rows, [{ payload: { room_id: f.id, round_id: f.round }, event: 'room-reactions', topic: `numora-room:${f.id}`, private: true }]);
      const playingFeed = await f.read(f.host); assert.equal(playingFeed.next_allowed_at, null);
      assert.deepEqual(playingFeed.reactions, feed.reactions);
    });

    await t.test('all six fixed kinds are accepted and arbitrary input and missing nonce are rejected', async () => {
      const f = await fixture();
      for (const kind of ['snail', 'thinking', 'tea', 'goose', 'popcorn', 'hype']) {
        await f.ageReactions(); assert.equal((await f.send(kind)).reactions.at(-1)?.kind, kind);
      }
      for (const kind of ['', '<script>', 'snail ', 'HYPE', null])
        await assert.rejects(user(f.late, () => rpc('public.numora_send_room_reaction', [f.code, f.id, f.round, randomUUID(), f.host, kind])), /available reactions/);
      await assert.rejects(user(f.late, () => rpc('public.numora_send_room_reaction', [f.code, f.id, f.round, null, f.host, 'hype'])), /retry ID/);
    });

    await t.test('nonce retries are idempotent and a server cooldown survives reads without slowing other spectators', async () => {
      const f = await fixture(), nonce = randomUUID();
      const first = await f.send('snail', f.late, f.host, nonce);
      assert.deepEqual((await f.send('snail', f.late, f.host, nonce)).reactions, first.reactions);
      await assert.rejects(f.send('hype', f.late, f.host, nonce), /retry does not match/);
      await assert.rejects(f.send('snail', f.late, f.guest, nonce), /retry does not match/);
      await assert.rejects(f.send('tea'), /Wait four seconds/);
      assert.equal((await f.read(f.late)).next_allowed_at, first.next_allowed_at);
      await f.join(f.outsider, 'Independent Watcher');
      assert.equal((await f.send('hype', f.outsider, f.guest)).reactions.length, 2);
      await f.ageReactions(5);
      assert.equal((await f.read(f.late)).next_allowed_at, null);
      assert.equal((await f.send('tea')).reactions.length, 3);
      assert.equal((await db.query<{ count: number }>('select count(*)::int as count from numora_private.room_reactions where room_id=$1', [f.id])).rows[0].count, 3);
    });

    await t.test('events expire at six seconds, retain nonce history briefly, and are pruned on new sends and bounded cleanup', async () => {
      const f = await fixture(), nonce = randomUUID();
      await f.send('thinking', f.late, f.host, nonce); await f.ageReactions(7);
      assert.deepEqual((await f.read()).reactions, []); assert.equal((await f.read(f.late)).next_allowed_at, null);
      assert.deepEqual((await f.send('thinking', f.late, f.host, nonce)).reactions, []);
      assert.equal((await db.query('select * from numora_private.room_reactions where room_id=$1', [f.id])).rows.length, 1);
      await f.ageReactions(60); await f.send('hype');
      assert.equal((await db.query('select * from numora_private.room_reactions where room_id=$1', [f.id])).rows.length, 1);
      await f.ageReactions(61);
      assert.equal(await rpc<number>('numora_private.cleanup_room_reactions'), 1);
      assert.equal(await rpc<number>('numora_private.cleanup_room_reactions'), 0);
      assert.match(migration, /limit 1000 for update skip locked/); assert.match(migration, /'numora-expire-reactions','\*\/5 \* \* \* \*'/);
    });

    await t.test('bounded feeds use stable chronological order, exclude expired and other-round events, and migration replay preserves live events', async () => {
      const f = await fixture();
      await f.send();
      await db.query(`insert into numora_private.room_reactions(room_id,round_id,client_id,user_id,nickname,target_id,target_nickname,kind,created_at,expires_at)
        select $1,$2,gen_random_uuid(),$3,'Angry Goose',$4,'Hungry Goose','hype',stamp,stamp+interval '6 seconds'
        from generate_series(1,20)n cross join (select clock_timestamp() as stamp)s`, [f.id, f.round, f.late, f.host]);
      const feed = await f.read(); assert.equal(feed.reactions.length, 12);
      const sorted = [...feed.reactions].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));
      assert.deepEqual(feed.reactions, sorted);
      const ids = feed.reactions.map(r => r.id); await db.exec(migration);
      assert.deepEqual((await f.read()).reactions.map(r => r.id), ids);
      await db.query('update numora_private.room_reactions set round_id=$2 where room_id=$1', [f.id, randomUUID()]);
      assert.deepEqual((await f.read()).reactions, []);
    });

    await t.test('reactions leave clocks, readiness, progress and scores intact and never cross a rematch', async () => {
      const f = await fixture();
      const playState = async () => ({
        room: (await db.query('select round_id,status,starts_at,paused_at,resumes_at,paused_ms,pause_id,pause_version from public.numora_rooms where id=$1', [f.id])).rows,
        players: (await db.query('select user_id,ready,progress_count,finished_at,given_up_at,elapsed_ms,resume_ready from public.numora_players where room_id=$1 order by user_id', [f.id])).rows,
        progress: (await db.query('select user_id,values,notes,updated_at from numora_private.progress where room_id=$1 order by user_id', [f.id])).rows,
      });
      const before = await playState(); await f.send(); assert.deepEqual(await playState(), before);
      await f.giveUp(f.host); await f.giveUp(f.guest);
      await asRole('service_role', null, () => rpc('public.numora_prepare_room_grid', [f.host, f.code, f.round, 'finished', JSON.stringify(board)], ['', '', '', '', '::jsonb']));
      await assert.rejects(f.read(), /round has changed/); await assert.rejects(f.send(), /round has changed/);
      const next = await user(f.host, () => rpc('public.numora_get_room', [f.code]));
      assert.deepEqual((await f.read(f.host, next.room.round_id)).reactions, []);
      assert.equal(JSON.stringify((await db.query('select * from numora_private.room_round_results where room_id=$1', [f.id])).rows).includes('snail'), false);
    });

    await t.test('expired rooms deny reactions before any heartbeat and cleanup cascades their transient events', async () => {
      const f = await fixture(); await f.send();
      await db.query("update public.numora_rooms set last_activity_at=clock_timestamp()-interval '25 hours' where id=$1", [f.id]);
      const before = (await db.query('select last_activity_at from public.numora_rooms where id=$1', [f.id])).rows;
      await assert.rejects(f.read(), expired); await assert.rejects(f.send(), expired);
      assert.deepEqual((await db.query('select last_activity_at from public.numora_rooms where id=$1', [f.id])).rows, before);
      assert.equal(await rpc<number>('numora_private.cleanup_expired_rooms'), 1);
      assert.equal((await db.query('select * from numora_private.room_reactions where room_id=$1', [f.id])).rows.length, 0);
    });
  } finally { await db.close(); }
});
