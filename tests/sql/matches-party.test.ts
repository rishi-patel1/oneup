import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync,readdirSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { generatePuzzle } from '../../src/game/generator';
import { generatePartyPuzzle } from '../../src/game/party-generator';

const dir=new URL('../../supabase/migrations/',import.meta.url);
const files=readdirSync(dir).filter(f=>f.endsWith('.sql')).sort();
const migrations=files.map(f=>readFileSync(new URL(f,dir),'utf8')).join('\n');
const standard=generatePuzzle({size:5,difficulty:'Easy',seed:'match-party-contract'});
const empty=(size=5)=>Array.from({length:size*size},()=>[] as number[]);
function ruleBoard(kind:string,notesRule='normal'){
 const n=5,solution=Array.from({length:25},(_,i)=>(Math.floor(i/n)+i%n)%n+1);
 const base={id:'party-test',title:'Party contract',description:'A server contract fixture.',size:5,difficulty:'Easy',givens:Array(25).fill(0),solution,rightWalls:Array(25).fill(false),bottomWalls:Array(25).fill(false),partyModifier:kind,notesRule};
 const byKind:Record<string,object>={standard:{},parity:{constraints:{parity:[{cell:0,parity:'odd'},{cell:1,parity:'even'}]}},twins:{constraints:{links:[{kind:'equal',cells:[0,9]}]}},consecutive:{constraints:{links:[{kind:'consecutive',cells:[0,1]}]}},forbidden:{constraints:{forbidden:[{cell:0,value:2}]}},rising:{constraints:{paths:[[0,1,2]]}},sums:{constraints:{links:[{kind:'sum',cells:[0,8],total:6}]}},blackout:{blocked:Array.from({length:25},(_,i)=>Math.floor(i/5)===2||i%5===2),solution:Array.from({length:25},(_,i)=>Math.floor(i/5)===2||i%5===2?0:(Math.floor(i/5)%3+i%5%3)%2+1)}};
 return {...base,...byKind[kind]};
}
function fullGrid(size:number,difficulty:string,modifier='sums',notesRule='normal'){
 return {id:'round-vote-test',title:'Whole round ballot',description:'A complete ballot contract fixture.',size,difficulty,
  givens:Array(size*size).fill(0),solution:Array.from({length:size*size},(_,i)=>(Math.floor(i/size)+i%size)%size+1),
  rightWalls:Array(size*size).fill(false),bottomWalls:Array(size*size).fill(false),partyModifier:modifier,notesRule,
  ...(modifier==='sums'?{constraints:{links:[{kind:'sum',cells:[0,size],total:3}]}}:modifier==='twins'?{constraints:{links:[{kind:'equal',cells:[0,size*2-1]}]}}:{})};
}
type State={room:{id:string;round_id:string;code:string;status:string;size:number;difficulty:string;starts_at:string|null;pause_version:number};players:{user_id:string;nickname:string;is_spectator:boolean;ready:boolean;active:boolean;progress_count:number;finished_at:string|null;elapsed_ms:number|null}[];match:null|{id:string;mode:string;round_number:number;total_rounds:number;completed_rounds:number;status:string;standings:{user_id:string;points:number;wins:number;rank:number}[]};party:null|{version:number;prepared:boolean;selection:string;modifier:string|null;notes_rule:string|null;votes:unknown[]};party_ballot?:{version:2;size:number|null;difficulty:string|null;votes:{user_id:string;size:number;difficulty:string}[]};puzzle:Record<string,unknown>|null;self:{values:number[];notes:number[][]}|null};

test('matches keep scoring private and authoritative while Party rules share one validated board',async t=>{
 const db=new PGlite();
 try{
  await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid;$$;grant usage on schema auth to anon,authenticated,service_role;create schema realtime;create table realtime.messages(extension text,topic text);alter table realtime.messages enable row level security;create function realtime.topic() returns text language sql stable as $$select current_setting('realtime.topic',true);$$;`);
  await db.exec(migrations);
  const rpc=async<T=State>(name:string,args:unknown[]=[],casts:string[]=[])=>{const params=args.map((_,i)=>`$${i+1}${casts[i]??''}`).join(',');return(await db.query<{data:T}>(`select ${name}(${params}) as data`,args)).rows[0].data;};
  const role=async<T>(name:string,id:string|null,fn:()=>Promise<T>)=>{await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id??'']);await db.exec(`set role ${name}`);try{return await fn();}finally{await db.exec('reset role');}};
  const user=<T>(id:string,fn:()=>Promise<T>)=>role('authenticated',id,fn);
  const service=<T>(fn:()=>Promise<T>)=>role('service_role',null,fn);
  async function fixture(mode='classic',rounds=3,double=false){
   const ids=Array.from({length:5},()=>randomUUID());for(const id of ids)await db.query('insert into auth.users(id) values($1)',[id]);
   const code=await service(()=>rpc<string>('public.numora_create_match_room',[ids[0],'Host',JSON.stringify(standard),mode,rounds,double],['','','::jsonb']));
   const read=(i=0)=>user(ids[i],()=>rpc('public.numora_get_room',[code]));
   const join=(i:number)=>user(ids[i],()=>rpc('public.numora_join_room',[code,`Player ${i}`]));
   await join(1);let state=await read();
   const prepare=(board:unknown=standard,phase='finished',version:number|null=null,newMatch=false,roundId?:string)=>service(()=>rpc<string>('public.numora_prepare_match_grid',[ids[0],code,roundId??state.room.round_id,phase,JSON.stringify(board),version,newMatch],['','','','','::jsonb']));
   const refresh=async()=>{state=await read();return state;};
   const ready=(i:number,value=true,token=state.room.round_id)=>user(ids[i],()=>rpc('public.numora_set_ready',[code,value,token]));
   const start=async()=>{state=await read();for(const p of state.players.filter(p=>p.active&&!p.is_spectator)){const i=ids.indexOf(p.user_id);await ready(i);}state=await user(ids[0],()=>rpc('public.numora_start_room',[code,state.room.round_id]));await db.query("update public.numora_rooms set starts_at=clock_timestamp()-interval '20 seconds' where code=$1",[code]);return refresh();};
   const giveUp=(i:number)=>user(ids[i],()=>rpc('public.numora_give_up_room',[code,state.room.round_id]));
   const finish=(i:number,board=standard as any,notes=empty(board.size))=>user(ids[i],()=>rpc('public.numora_submit_solution',[code,board.solution,JSON.stringify(notes),state.room.round_id,state.room.pause_version],['','::integer[]','::jsonb']));
   const save=(i:number,values:number[],notes:number[][])=>user(ids[i],()=>rpc('public.numora_save_progress',[code,values,JSON.stringify(notes),state.room.round_id,state.room.pause_version],['','::integer[]','::jsonb']));
   const vote=(i:number,selection='choose',modifier='blackout',notes='normal',token=state.room.round_id)=>user(ids[i],()=>rpc('public.numora_vote_party',[code,token,selection,modifier,notes]));
   const roundVote=(i:number,selection='choose',size:number|null=5,difficulty:string|null='Easy',modifier:string|null='blackout',notes:string|null='normal',token=state.room.round_id)=>user(ids[i],()=>rpc('public.numora_vote_round',[code,token,selection,size,difficulty,modifier,notes]));
   return{ids,code,read,join,prepare,refresh,ready,start,giveUp,finish,save,vote,roundVote,state:()=>state};
  }

  await t.test('all seven structural families validate and legal but wrong drafts remain saveable',async()=>{
   for(const kind of ['standard','blackout','parity','twins','consecutive','forbidden','rising','sums']){
    const b=ruleBoard(kind);assert.equal(await rpc('numora_private.puzzle_valid',[JSON.stringify(b)],['::jsonb']),true,kind);
    const blank=Array(25).fill(0);assert.equal(await rpc('numora_private.board_valid',[JSON.stringify(b),blank,false],['::jsonb','::integer[]']),true);
    assert.equal(await rpc('numora_private.board_valid',[JSON.stringify(b),blank,true],['::jsonb','::integer[]']),false);
    const wrong=[...b.solution];const at=b.solution.findIndex(x=>x!==0);wrong[at]=wrong[at]===1?2:1;
    assert.equal(await rpc('numora_private.board_valid',[JSON.stringify(b),wrong,false],['::jsonb','::integer[]']),true,kind);
    assert.equal(await rpc('numora_private.board_valid',[JSON.stringify(b),wrong,true],['::jsonb','::integer[]']),false,kind);
   }
   const hole=ruleBoard('blackout'),filled=[...hole.solution];filled[2]=1;
   assert.equal(await rpc('numora_private.board_valid',[JSON.stringify(hole),filled,false],['::jsonb','::integer[]']),false);
   for(const bad of [{...hole,blocked:[true]},{...hole,blocked:Array(25).fill(true)},{...ruleBoard('parity'),constraints:{parity:[{cell:0.5,parity:'odd'}]}},{...ruleBoard('twins'),constraints:{links:[{kind:'equal',cells:[0,0]}]}},{...ruleBoard('rising'),constraints:{paths:[[0,6]]}},{...ruleBoard('sums'),constraints:{links:[{kind:'sum',cells:[0,8],total:5.5}]}},{...ruleBoard('forbidden'),constraints:{forbidden:[{cell:0,value:6}]}},{...ruleBoard('parity'),constraints:{solution:[]}}, {...ruleBoard('standard'),partyModifier:'hacked'}]){
    assert.equal(await rpc('numora_private.puzzle_valid',[JSON.stringify(bad)],['::jsonb']),false);
   }
  });
  await t.test('generated Party puzzles agree with SQL validation at every supported grid size',async()=>{
   for(const size of [5,6,7,8,9,10] as const)for(const modifier of ['blackout','parity','twins','consecutive','forbidden','rising','sums'] as const){
    const board=generatePartyPuzzle({size,difficulty:'Medium',seed:`party-sql-${size}-${modifier}`,modifier,notesRule:'single'});
    assert.equal(await rpc('numora_private.puzzle_valid',[JSON.stringify(board)],['::jsonb']),true,`${size}:${modifier}`);
    assert.equal(await rpc('numora_private.board_valid',[JSON.stringify(board),board.solution,true],['::jsonb','::integer[]']),true,`${size}:${modifier}`);
   }
  });
  await t.test('Quick rooms retain their existing unbounded race flow and have no match metadata',async()=>{
   const f=await fixture('quick');assert.equal(f.state().match??null,null);assert.equal(f.state().party??null,null);
   await f.start();await f.giveUp(0);await f.giveUp(1);await f.refresh();await f.prepare();await f.refresh();assert.equal(f.state().room.status,'lobby');assert.equal(f.state().match??null,null);
  });
  await t.test('Classic records three rounds once, includes DNFs, keeps a fixed roster and requires an explicit rematch',async()=>{
   const f=await fixture();const firstId=f.state().match!.id;
   await f.start();await f.join(2);assert.equal((await f.read(2)).players.find(p=>p.user_id===f.ids[2])!.is_spectator,true);
   await f.finish(0);await f.giveUp(1);let s=await f.refresh();assert.equal(s.match!.completed_rounds,1);assert.equal(s.match!.standings.find(p=>p.user_id===f.ids[0])!.points,5);assert.equal(s.match!.standings.find(p=>p.user_id===f.ids[1])!.points,0);
   await f.finish(0);assert.equal((await f.refresh()).match!.standings.find(p=>p.user_id===f.ids[0])!.points,5);
   const old=s.room.round_id;await f.prepare();s=await f.refresh();assert.equal(s.match!.round_number,2);assert.equal(s.players.find(p=>p.user_id===f.ids[2])!.is_spectator,true);await assert.rejects(f.ready(2),/spectator/);await assert.rejects(f.ready(0,true,old),/round has changed/);
   await f.start();await f.finish(1);await f.giveUp(0);await f.refresh();await f.prepare();await f.refresh();await f.start();await f.finish(0);await db.query('update public.numora_players set elapsed_ms=1000 where room_id=$1 and user_id=$2',[f.state().room.id,f.ids[0]]);await f.finish(1);s=await f.refresh();
   assert.equal(s.match!.status,'finished');assert.equal(s.match!.completed_rounds,3);assert.equal(s.match!.standings.find(p=>p.user_id===f.ids[0])!.points,10);assert.equal(s.match!.standings.find(p=>p.user_id===f.ids[1])!.points,8);
   for(const name of ['public.numora_prepare_room_grid','numora_private.prepare_room_grid'])await assert.rejects(service(()=>rpc(name,[f.ids[0],f.code,s.room.round_id,'finished',JSON.stringify(standard)],['','','','','::jsonb'])),/match has finished/);
   await assert.rejects(f.prepare(),/match has finished/);await f.prepare(standard,'finished',null,true);s=await f.refresh();assert.equal(s.room.status,'lobby');assert.equal(s.match!.round_number,1);assert.equal(s.match!.completed_rounds,0);assert.equal(s.match!.status,'setup');assert.notEqual(s.match!.id,firstId);assert.deepEqual(s.match!.standings,[]);assert.ok(s.players.every(p=>!p.is_spectator));
  });
  await t.test('five-round matches stop at five and inactive departures do not block a new round',async()=>{
   const f=await fixture('classic',5);await f.join(2);await f.refresh();
   await db.query('update public.numora_players set active=false where room_id=$1 and user_id=$2',[f.state().room.id,f.ids[2]]);
   for(let round=1;round<=5;round++){
    await f.start();assert.equal(f.state().players.find(p=>p.user_id===f.ids[2])!.is_spectator,true);
    await f.giveUp(0);await f.giveUp(1);await f.refresh();if(round<5){await f.prepare();await f.refresh();}
   }
   assert.equal(f.state().match!.status,'finished');assert.equal(f.state().match!.completed_rounds,5);assert.equal(f.state().match!.standings.length,2);
   const lonely=await fixture();await db.query('update public.numora_players set active=false where room_id=$1 and user_id=$2',[lonely.state().room.id,lonely.ids[1]]);await lonely.ready(0);await assert.rejects(user(lonely.ids[0],()=>rpc('public.numora_start_room',[lonely.code,lonely.state().room.round_id])),/Invite at least one/);
  });
  await t.test('Party votes resolve majority with host tie breaks and invalidate prepared readiness',async()=>{
   const f=await fixture('party');await f.join(2);await f.refresh();assert.equal(f.state().party!.prepared,false);await assert.rejects(f.ready(0),/Apply.*Party vote/);
   await f.vote(0,'choose','parity','normal');await f.vote(1,'mystery','twins','none');let s=await f.refresh();assert.equal(s.party!.selection,'choose');assert.equal(s.party!.modifier,'parity');assert.equal(s.party!.notes_rule,'normal');
   await f.vote(2,'mystery','blackout','none');s=await f.refresh();assert.equal(s.party!.selection,'mystery');assert.equal(s.party!.modifier,null);assert.equal(s.party!.notes_rule,null);
   const context=await user(f.ids[0],()=>rpc<any>('public.numora_get_party_context',[f.code,s.room.round_id]));assert.equal(context.notes_rule,null);assert.equal(context.modifier,null);assert.equal(context.size,null);assert.equal(context.difficulty,null);
   const b=ruleBoard('twins','none');await assert.rejects(f.prepare(b,'lobby',context.version-1),/Party vote has changed/);await assert.rejects(f.prepare(ruleBoard('standard','normal'),'lobby',context.version),/does not match.*Party vote/);
   const old=s.room.round_id;await f.prepare(b,'lobby',context.version);s=await f.refresh();assert.notEqual(s.room.round_id,old);assert.equal(s.party!.prepared,true);assert.equal(s.party!.votes.length,3);assert.equal(s.party!.modifier,null);assert.equal(s.puzzle,null);
   await f.ready(0);const version=s.party!.version;await f.vote(1,'choose','sums','single');s=await f.refresh();assert.ok(s.party!.version>version);assert.equal(s.party!.prepared,false);assert.ok(s.players.every(p=>!p.ready));
   const before=s.party!.version;await f.vote(1,'choose','sums','single');assert.equal((await f.refresh()).party!.version,before);
   await assert.rejects(f.vote(0,'choose','parity','normal',old),/round has changed/);
  });
  await t.test('Party reveal, notes limits, blocked-cell progress and incoming-player enrollment follow the round',async()=>{
   const f=await fixture('party');await f.vote(0,'choose','blackout','single');await f.vote(1,'choose','blackout','single');let s=await f.refresh();const b=ruleBoard('blackout','single');await f.prepare(b,'lobby',s.party!.version);await f.refresh();await f.start();s=f.state();assert.equal(s.party!.modifier,'blackout');assert.equal(s.party!.notes_rule,'single');assert.equal(s.party!.prepared,true);assert.deepEqual(s.puzzle!.blocked,b.blocked);assert.equal(s.puzzle!.notesRule,'single');assert.ok(!/"(?:solution|seed|generation)"/.test(JSON.stringify(s)));
   const notes=empty();notes[0]=[1,2];await assert.rejects(f.save(0,Array(25).fill(0),notes),/Notes must follow/);notes[0]=[];notes[2]=[1];await assert.rejects(f.save(0,Array(25).fill(0),notes),/blocked cells empty/);notes[2]=[];notes[0]=[1];await f.save(0,Array(25).fill(0),notes);
   await f.join(2);assert.equal((await f.read(2)).players.find(p=>p.user_id===f.ids[2])!.is_spectator,true);
   await db.query("update public.numora_rooms set paused_at=clock_timestamp()-interval '5 seconds',resumes_at=clock_timestamp()-interval '1 second',pause_id=gen_random_uuid(),pause_version=pause_version+1 where id=$1",[s.room.id]);f.state().room.pause_version++;
   const blockedNotes=empty();blockedNotes[2]=[1];await assert.rejects(f.finish(0,b,blockedNotes),/blocked cells empty/);
   await f.finish(0,b);await f.giveUp(1);s=await f.refresh();assert.equal(s.players.find(p=>p.user_id===f.ids[0])!.progress_count,16);
   await f.prepare();s=await f.refresh();assert.equal(s.party!.prepared,false);assert.equal(s.party!.votes.length,0);assert.equal(s.players.find(p=>p.user_id===f.ids[2])!.is_spectator,false);assert.equal(s.match!.round_number,2);
   await f.vote(0,'choose','standard','none');await f.vote(1,'choose','standard','none');s=await f.refresh();const plain=ruleBoard('standard','none');await f.prepare(plain,'lobby',s.party!.version);await f.refresh();await f.start();s=f.state();assert.equal(s.match!.standings.find(p=>p.user_id===f.ids[2])!.points,0);assert.equal(s.match!.standings.length,3);notes[0]=[1];await assert.rejects(f.save(0,Array(25).fill(0),notes),/notes rule/);
   await db.query("update public.numora_rooms set paused_at=clock_timestamp()-interval '5 seconds',resumes_at=clock_timestamp()-interval '1 second',pause_id=gen_random_uuid(),pause_version=pause_version+1 where id=$1",[s.room.id]);f.state().room.pause_version++;
   await assert.rejects(f.save(0,Array(25).fill(0),notes),/notes rule/);await f.save(0,Array(25).fill(0),empty());
  });
  await t.test('one complete round setup wins rather than a mixture of independent majorities',async()=>{
   const f=await fixture('party');await f.join(2);await f.join(3);await f.refresh();
   await f.roundVote(0,'choose',5,'Easy','parity','normal');
   await f.roundVote(1,'choose',8,'Hard','sums','single');
   await f.roundVote(2,'choose',8,'Hard','sums','single');
   await f.roundVote(3,'choose',5,'Easy','sums','normal');
   let s=await f.refresh();assert.equal(s.party!.selection,'choose');assert.equal(s.party!.modifier,'sums');assert.equal(s.party!.notes_rule,'single');assert.equal(s.party_ballot!.size,8);assert.equal(s.party_ballot!.difficulty,'Hard');
   assert.deepEqual(Object.keys(s.party!).sort(),['modifier','notes_rule','prepared','selection','version','votes']);
   assert.ok(s.party!.votes.every(v=>Object.keys(v as object).sort().join(',')==='modifier,notes_rule,selection,user_id'));
   await assert.rejects(f.prepare(fullGrid(5,'Hard','sums','single'),'lobby',s.party!.version),/does not match.*Party vote/);
   await assert.rejects(f.prepare(fullGrid(8,'Easy','sums','single'),'lobby',s.party!.version),/does not match.*Party vote/);
   await assert.rejects(f.prepare(fullGrid(8,'Hard','sums','normal'),'lobby',s.party!.version),/does not match.*Party vote/);
   await assert.rejects(f.prepare(fullGrid(8,'Hard','twins','single'),'lobby',s.party!.version),/does not match.*Party vote/);
   await f.prepare(fullGrid(8,'Hard','sums','single'),'lobby',s.party!.version);s=await f.refresh();assert.equal(s.room.size,8);assert.equal(s.room.difficulty,'Hard');assert.equal(s.party!.prepared,true);
   await f.ready(0);const previousVersion=s.party!.version;
   await f.roundVote(1,'choose',9,'Medium','rising','none');s=await f.refresh();assert.ok(s.party!.version>previousVersion);assert.equal(s.party!.prepared,false);assert.ok(s.players.every(p=>!p.ready));
   await assert.rejects(f.prepare(fullGrid(8,'Hard','sums','single'),'lobby',previousVersion),/Party vote has changed/);
  });
  await t.test('the host breaks only complete-ballot ties and cannot overrule more votes',async()=>{
   const f=await fixture('party');await f.join(2);await f.refresh();
   await f.roundVote(0,'choose',10,'Hard','sums','none');await f.roundVote(1,'choose',5,'Easy','blackout','normal');
   let s=await f.refresh();assert.equal(s.party_ballot!.size,10);assert.equal(s.party!.modifier,'sums');
   await f.roundVote(2,'choose',5,'Easy','blackout','normal');s=await f.refresh();assert.equal(s.party_ballot!.size,5);assert.equal(s.party!.modifier,'blackout');assert.equal(s.party!.notes_rule,'normal');
   await db.query('update public.numora_players set active=false where room_id=$1 and user_id=$2',[s.room.id,f.ids[0]]);
   s=await f.read(1);assert.equal(s.party_ballot!.size,5);assert.equal(s.party_ballot!.votes.length,2);
  });
  await t.test('Mystery is one canonical ballot and hides grid settings even from member table reads until countdown',async()=>{
   const f=await fixture('party');await f.roundVote(0,'mystery',10,'Hard','sums','none');let s=await f.refresh();const version=s.party!.version;
   await f.roundVote(0,'mystery',null,null,null,null);s=await f.refresh();assert.equal(s.party!.version,version);
   await f.roundVote(1,'mystery',5,'Easy','twins','single');s=await f.refresh();assert.equal(s.party!.selection,'mystery');assert.equal(s.party_ballot!.size,null);assert.equal(s.party_ballot!.difficulty,null);
   assert.ok(s.party_ballot!.votes.every(v=>v.size===6&&v.difficulty==='Medium'));
   assert.ok(s.party!.votes.every((v:any)=>v.modifier==='blackout'&&v.notes_rule==='normal'));
   const context=await user(f.ids[0],()=>rpc<any>('public.numora_get_party_context',[f.code,s.room.round_id]));assert.equal(context.ballot_version,2);for(const key of ['size','difficulty','modifier','notes_rule'])assert.equal(context[key],null);
   const actual=fullGrid(10,'Hard','twins','none');await f.prepare(actual,'lobby',s.party!.version);s=await f.refresh();assert.equal(s.room.size,6);assert.equal(s.room.difficulty,'Medium');assert.equal(s.party_ballot!.size,null);assert.equal(s.party_ballot!.difficulty,null);assert.equal(s.puzzle,null);assert.equal(s.self,null);
   const publicSettings=await user(f.ids[1],()=>db.query<{size:number;difficulty:string}>('select size,difficulty from public.numora_rooms where id=$1',[s.room.id]));assert.deepEqual(publicSettings.rows,[{size:6,difficulty:'Medium'}]);
   for(const p of s.players)assert.equal((p as any).grid_vote,null);
   await f.ready(0);await f.ready(1);s=await user(f.ids[0],()=>rpc('public.numora_start_room',[f.code,s.room.round_id]));assert.equal(s.room.status,'racing');assert.equal(s.room.size,10);assert.equal(s.room.difficulty,'Hard');assert.equal(s.party_ballot!.size,10);assert.equal(s.party_ballot!.difficulty,'Hard');assert.equal(s.party!.modifier,'twins');assert.equal(s.party!.notes_rule,'none');assert.equal(s.puzzle,null);
  });
  await t.test('single round ballot validates settings, membership and version while the legacy grid vote cannot bypass it',async()=>{
   const f=await fixture('party');let s=f.state();
   for(const args of [[4,'Easy','blackout','normal'],[11,'Easy','blackout','normal'],[5,'Expert','blackout','normal'],[5,'Easy','broken','normal'],[5,'Easy','blackout','many'],[null,'Easy','blackout','normal'],[5,null,'blackout','normal']]){
    await assert.rejects(user(f.ids[0],()=>rpc('public.numora_vote_round',[f.code,s.room.round_id,'choose',...args])),/Choose a grid size/);
   }
   for(const size of [5,6,7,8,9,10]){await f.roundVote(0,'choose',size,'Medium','parity','single');s=await f.refresh();assert.equal(s.party_ballot!.size,size);}
   await assert.rejects(user(f.ids[0],()=>rpc('public.numora_vote_grid',[f.code,s.room.round_id,'lobby',8,'Hard'])),/single round vote/);
   for(const name of ['anon','authenticated','service_role'])await assert.rejects(role(name,name==='authenticated'?f.ids[4]:null,()=>rpc('public.numora_vote_round',[f.code,s.room.round_id,'choose',5,'Easy','blackout','normal'])),/permission denied|Sign in|Join this room/);
   await assert.rejects(f.roundVote(0,'choose',5,'Easy','blackout','normal',randomUUID()),/round has changed/);
   await db.query('update public.numora_players set is_spectator=true where room_id=$1 and user_id=$2',[s.room.id,f.ids[1]]);await assert.rejects(f.roundVote(1),/Only players in the next round/);
   await db.query("update public.numora_rooms set last_activity_at=clock_timestamp()-interval '25 hours' where code=$1",[f.code]);await assert.rejects(f.roundVote(0),/room has expired/);
  });
  await t.test('players can join prepared Mystery lobbies of any hidden size and then start with matching private progress',async()=>{
   for(const size of [5,10]){
    const f=await fixture('party');await f.roundVote(0,'mystery');await f.roundVote(1,'mystery');let s=await f.refresh();const board=fullGrid(size,'Hard','sums','single');
    await f.prepare(board,'lobby',s.party!.version);s=await f.refresh();assert.equal(s.party!.prepared,true);assert.equal(s.room.size,6);
    await f.join(2);s=await f.refresh();assert.equal(s.party!.prepared,false);assert.equal(s.players.length,3);assert.equal(s.players.find(p=>p.user_id===f.ids[2])!.is_spectator,false);
    const progress=(await db.query<{count:number}>('select cardinality(values) count from numora_private.progress where room_id=$1 and user_id=$2',[s.room.id,f.ids[2]])).rows[0];assert.equal(progress.count,size*size);
    await f.prepare(board,'lobby',s.party!.version);await f.refresh();await f.start();s=await f.read(2);assert.equal(s.room.size,size);assert.equal(s.puzzle!.size,size);assert.equal(s.self!.values.length,size*size);assert.equal(s.self!.notes.length,size*size);assert.equal(s.party_ballot!.size,size);
   }
  });
  await t.test('replaying the ballot migration preserves prepared complete votes, Mystery grids and readiness',async()=>{
   const migration=readFileSync(new URL('20261202080531_numora_unified_party_ballot.sql',dir),'utf8');
   const chosen=await fixture('party');await chosen.roundVote(0,'choose',8,'Hard','sums','single');await chosen.roundVote(1,'choose',8,'Hard','sums','single');let s=await chosen.refresh();await chosen.prepare(fullGrid(8,'Hard','sums','single'),'lobby',s.party!.version);s=await chosen.refresh();await chosen.ready(0);
   const chooseBefore=await chosen.refresh();
   const mystery=await fixture('party');await mystery.roundVote(0,'mystery');await mystery.roundVote(1,'mystery');s=await mystery.refresh();const board=fullGrid(10,'Hard','sums','none');await mystery.prepare(board,'lobby',s.party!.version);await mystery.refresh();await mystery.ready(0);const mysteryBefore=await mystery.refresh();
   await db.exec(migration);
   for(const [f,before] of [[chosen,chooseBefore],[mystery,mysteryBefore]] as const){
    const after=await f.refresh();assert.deepEqual(after.room,before.room);assert.deepEqual(after.party,before.party);assert.deepEqual(after.party_ballot,before.party_ballot);assert.equal(after.players.find(p=>p.user_id===f.ids[0])!.ready,true);
   }
   assert.equal((await db.query<{data:any}>('select data from numora_private.puzzles where room_id=$1',[mysteryBefore.room.id])).rows[0].data.size,10);
   await mystery.ready(1);s=await user(mystery.ids[0],()=>rpc('public.numora_start_room',[mystery.code,mysteryBefore.room.round_id]));const raceBefore=s;
   await db.exec(migration);s=await mystery.refresh();assert.deepEqual(s.room,raceBefore.room);assert.deepEqual(s.party,raceBefore.party);assert.deepEqual(s.party_ballot,raceBefore.party_ballot);assert.equal(s.room.size,10);assert.equal(s.room.difficulty,'Hard');
  });
  await t.test('Party final points double only when selected, equal times share placement and match rank',async()=>{
   const f=await fixture('party',3,true);
   for(let round=1;round<=3;round++){
    await f.vote(0,'choose','standard','normal');await f.vote(1,'choose','standard','normal');let s=await f.refresh();const b=ruleBoard('standard');await f.prepare(b,'lobby',s.party!.version);await f.refresh();await f.start();
    await db.query('update public.numora_players set finished_at=clock_timestamp(),elapsed_ms=1000 where room_id=$1',[f.state().room.id]);
    await db.query("update public.numora_rooms set status='finished' where id=$1",[f.state().room.id]);s=await f.refresh();assert.ok(s.match!.standings.every(p=>p.points===(round===3?20:round*5)&&p.rank===1&&p.wins===round));
    if(round<3){await f.prepare();await f.refresh();}
   }
   assert.equal(f.state().match!.status,'finished');assert.equal((await db.query('select * from numora_private.match_rounds where match_id=$1',[f.state().match!.id])).rows.length,3);
  });
  await t.test('electorate changes invalidate the prepared choice and clear readiness',async()=>{
   const f=await fixture('party');await f.vote(0,'choose','parity');let s=await f.refresh();await f.prepare(ruleBoard('parity'),'lobby',s.party!.version);s=await f.refresh();await f.ready(0);const version=s.party!.version;await f.join(2);s=await f.refresh();assert.ok(s.party!.version>version);assert.equal(s.party!.prepared,false);assert.ok(s.players.every(p=>!p.ready));
  });
  await t.test('authorization denies outsiders, spectators, stale or expired rooms and direct score/table writes',async()=>{
   const f=await fixture('party');const s=f.state();for(const name of ['anon','authenticated','service_role'])await assert.rejects(role(name,name==='authenticated'?f.ids[4]:null,()=>rpc('public.numora_vote_party',[f.code,s.room.round_id,'choose','blackout','normal'])),/permission denied|Sign in|Join this room/);
   await assert.rejects(user(f.ids[1],()=>rpc('public.numora_create_match_room',[f.ids[0],'Host',JSON.stringify(standard),'classic',3,false],['','','::jsonb'])),/permission denied/);
   await assert.rejects(user(f.ids[0],()=>rpc('numora_private.start_room_before_matches',[f.code,s.room.round_id])),/permission denied/);
   await assert.rejects(user(f.ids[0],()=>db.query('select * from numora_private.room_matches')),/permission denied/);
   await assert.rejects(user(f.ids[0],()=>db.query('update numora_private.match_scores set points=10')),/permission denied/);
   await assert.rejects(f.vote(0,'choose','hacked'),/Choose a Party challenge/);await assert.rejects(f.vote(0,'choose','parity','many'),/Choose a Party challenge/);
   await db.query("update public.numora_rooms set last_activity_at=clock_timestamp()-interval '25 hours' where code=$1",[f.code]);await assert.rejects(f.vote(0),/room has expired/);
  });
 }finally{await db.close();}
});
