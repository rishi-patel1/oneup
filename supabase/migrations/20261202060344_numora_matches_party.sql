-- Shared Party rules and room-scoped three/five-round matches. Existing Quick
-- races and daily puzzles retain their original behavior and access model.
create or replace function numora_private.blocked_cell(p_puzzle jsonb,p_cell integer)
returns boolean language sql immutable security invoker set search_path='' as $$
  select coalesce((p_puzzle->'blocked'->>p_cell)::boolean,false);
$$;
create or replace function numora_private.party_cell_valid(p_cell jsonb,p_puzzle jsonb)
returns boolean language plpgsql immutable security invoker set search_path='' as $$
declare v integer; n integer:=(p_puzzle->>'size')::integer;
begin
  if jsonb_typeof(p_cell) is distinct from 'number' then return false; end if;
  v:=(p_cell#>>'{}')::integer;
  return (p_cell#>>'{}')::numeric=v and v between 0 and n*n-1 and not numora_private.blocked_cell(p_puzzle,v);
exception when others then return false;
end;$$;

create or replace function numora_private.party_rules_valid(p_puzzle jsonb)
returns boolean language plpgsql immutable security invoker set search_path='' as $$
declare
  n integer:=(p_puzzle->>'size')::integer; c integer:=n*n; v jsonb; e jsonb; a jsonb; item jsonb;
  i integer; j integer; k integer; v_number integer; v_total integer; seen text[]:=array[]::text[]; sig text;
  v_modifier text:=p_puzzle->>'partyModifier'; v_constraints jsonb:=p_puzzle->'constraints';
  v_parity integer:=0;v_links integer:=0;v_forbidden integer:=0;v_paths integer:=0;v_blocks integer:=0;
begin
  if n not between 5 and 10 then return false; end if;
  if p_puzzle?'notesRule' and (jsonb_typeof(p_puzzle->'notesRule') is distinct from 'string' or p_puzzle->>'notesRule' not in ('normal','none','single')) then return false;end if;
  if p_puzzle?'partyModifier' and (jsonb_typeof(p_puzzle->'partyModifier') is distinct from 'string' or v_modifier not in ('standard','blackout','parity','twins','consecutive','forbidden','rising','sums')) then return false;end if;
  if p_puzzle?'blocked' then
    v:=p_puzzle->'blocked';
    if jsonb_typeof(v) is distinct from 'array' or jsonb_array_length(v)<>c then return false;end if;
    for e in select value from jsonb_array_elements(v) loop
      if jsonb_typeof(e)<>'boolean' then return false;end if;
      if e='true'::jsonb then v_blocks:=v_blocks+1;end if;
    end loop;
    if v_blocks=c then return false;end if;
  end if;
  if p_puzzle?'constraints' then
    if jsonb_typeof(v_constraints) is distinct from 'object' or exists(select 1 from jsonb_object_keys(v_constraints) key where key not in ('parity','links','forbidden','paths')) then return false;end if;
    for sig in select key from jsonb_object_keys(v_constraints) key loop
      v:=v_constraints->sig;
      if jsonb_typeof(v) is distinct from 'array' or jsonb_array_length(v)>(case sig when 'links' then 12 when 'paths' then 8 else 100 end) then return false;end if;
    end loop;
    seen:=array[]::text[];
    for e in select value from jsonb_array_elements(coalesce(v_constraints->'parity','[]'::jsonb)) loop
      if jsonb_typeof(e)<>'object' or exists(select 1 from jsonb_object_keys(e) key where key not in ('cell','parity')) or not numora_private.party_cell_valid(e->'cell',p_puzzle) or jsonb_typeof(e->'parity') is distinct from 'string' or e->>'parity' not in ('odd','even') then return false;end if;
      sig:=e->>'cell';if sig=any(seen) then return false;end if;seen:=array_append(seen,sig);v_parity:=v_parity+1;
    end loop;
    seen:=array[]::text[];
    for e in select value from jsonb_array_elements(coalesce(v_constraints->'links','[]'::jsonb)) loop
      if jsonb_typeof(e)<>'object' or exists(select 1 from jsonb_object_keys(e) key where key not in ('kind','cells','total')) or jsonb_typeof(e->'kind') is distinct from 'string' or e->>'kind' not in ('equal','consecutive','sum') or jsonb_typeof(e->'cells') is distinct from 'array' or jsonb_array_length(e->'cells')<>2 then return false;end if;
      if not numora_private.party_cell_valid(e->'cells'->0,p_puzzle) or not numora_private.party_cell_valid(e->'cells'->1,p_puzzle) then return false;end if;
      i:=(e->'cells'->>0)::integer;j:=(e->'cells'->>1)::integer;if i=j then return false;end if;
      if e->>'kind'='sum' then
        if jsonb_typeof(e->'total') is distinct from 'number' then return false;end if;
        v_total:=(e->>'total')::integer;if (e->>'total')::numeric<>v_total or v_total not between 2 and 2*n then return false;end if;
      elsif e?'total' then return false;end if;
      sig:=(e->>'kind')||':'||least(i,j)||':'||greatest(i,j);if sig=any(seen) then return false;end if;seen:=array_append(seen,sig);v_links:=v_links+1;
    end loop;
    seen:=array[]::text[];
    for e in select value from jsonb_array_elements(coalesce(v_constraints->'forbidden','[]'::jsonb)) loop
      if jsonb_typeof(e)<>'object' or exists(select 1 from jsonb_object_keys(e) key where key not in ('cell','value')) or not numora_private.party_cell_valid(e->'cell',p_puzzle) or jsonb_typeof(e->'value') is distinct from 'number' then return false;end if;
      v_number:=(e->>'value')::integer;if (e->>'value')::numeric<>v_number or v_number not between 1 and n then return false;end if;
      sig:=(e->>'cell')||':'||v_number;if sig=any(seen) then return false;end if;seen:=array_append(seen,sig);v_forbidden:=v_forbidden+1;
    end loop;
    for a in select value from jsonb_array_elements(coalesce(v_constraints->'paths','[]'::jsonb)) loop
      if jsonb_typeof(a)<>'array' or jsonb_array_length(a) not between 2 and n then return false;end if;
      seen:=array[]::text[];j:=null;
      for item in select value from jsonb_array_elements(a) loop
        if not numora_private.party_cell_valid(item,p_puzzle) then return false;end if;i:=(item#>>'{}')::integer;
        sig:=i::text;if sig=any(seen) then return false;end if;seen:=array_append(seen,sig);
        if j is not null and abs(i/n-j/n)+abs(i%n-j%n)<>1 then return false;end if;j:=i;
      end loop;v_paths:=v_paths+1;
    end loop;
  end if;
  -- Metadata binds the generated rule family to the selected Party challenge.
  if v_modifier is not null then
    if v_modifier='standard' and v_blocks+v_parity+v_links+v_forbidden+v_paths<>0 then return false;end if;
    if v_modifier='blackout' and (v_blocks=0 or v_parity+v_links+v_forbidden+v_paths<>0) then return false;end if;
    if v_modifier='parity' and (v_parity=0 or v_blocks+v_links+v_forbidden+v_paths<>0) then return false;end if;
    if v_modifier='forbidden' and (v_forbidden=0 or v_blocks+v_parity+v_links+v_paths<>0) then return false;end if;
    if v_modifier='rising' and (v_paths=0 or v_blocks+v_parity+v_links+v_forbidden<>0) then return false;end if;
    if v_modifier in ('twins','consecutive','sums') then
      if v_links=0 or v_blocks+v_parity+v_forbidden+v_paths<>0 then return false;end if;
      if exists(select 1 from jsonb_array_elements(v_constraints->'links') q where q->>'kind'<>case v_modifier when 'twins' then 'equal' when 'sums' then 'sum' else 'consecutive' end) then return false;end if;
    end if;
  end if;
  return true;
exception when others then return false;
end;$$;

create or replace function numora_private.board_valid(p_puzzle jsonb,p_values integer[],p_complete boolean)
returns boolean language plpgsql immutable security invoker set search_path='' as $$
declare
 n integer:=(p_puzzle->>'size')::integer;givens integer[];direction integer;line integer;off integer;idx integer;
 run integer[];seen integer[];cell integer;length integer;v jsonb;e jsonb;i integer;j integer;prior integer;
begin
 if n not between 5 and 10 or not numora_private.party_rules_valid(p_puzzle) or p_values is null or array_ndims(p_values)<>1 or array_lower(p_values,1)<>1 or cardinality(p_values)<>n*n then return false;end if;
 givens:=numora_private.int_array(p_puzzle->'givens',n*n,n,true);
 for idx in 0..n*n-1 loop
  if p_values[idx+1] is null or p_values[idx+1] not between 0 and n or (givens[idx+1]<>0 and givens[idx+1]<>p_values[idx+1]) then return false;end if;
  if numora_private.blocked_cell(p_puzzle,idx) and (p_values[idx+1]<>0 or givens[idx+1]<>0) then return false;end if;
 end loop;
 if not p_complete then return true;end if;
 for direction in 0..1 loop
  for line in 0..n-1 loop
   run:=array[]::integer[];
   for off in 0..n loop
    idx:=case when direction=0 then line*n+off else off*n+line end;
    if off=n or numora_private.blocked_cell(p_puzzle,idx) then
      if cardinality(run)>0 then
       length:=cardinality(run);seen:=array[]::integer[];
       foreach cell in array run loop
        if p_values[cell+1] not between 1 and length or p_values[cell+1]=any(seen) then return false;end if;seen:=array_append(seen,p_values[cell+1]);
       end loop;run:=array[]::integer[];
      end if;
    else
      run:=array_append(run,idx);
      if (case when direction=0 then p_puzzle->'rightWalls' else p_puzzle->'bottomWalls' end ->>idx)::boolean then
       length:=cardinality(run);seen:=array[]::integer[];
       foreach cell in array run loop
        if p_values[cell+1] not between 1 and length or p_values[cell+1]=any(seen) then return false;end if;seen:=array_append(seen,p_values[cell+1]);
       end loop;run:=array[]::integer[];
      end if;
    end if;
   end loop;
  end loop;
 end loop;
 v:=coalesce(p_puzzle->'constraints','{}'::jsonb);
 for e in select value from jsonb_array_elements(coalesce(v->'parity','[]'::jsonb)) loop
   i:=(e->>'cell')::integer;if p_values[i+1]%2<>(case e->>'parity' when 'odd' then 1 else 0 end) then return false;end if;
 end loop;
 for e in select value from jsonb_array_elements(coalesce(v->'forbidden','[]'::jsonb)) loop
   if p_values[(e->>'cell')::integer+1]=(e->>'value')::integer then return false;end if;
 end loop;
 for e in select value from jsonb_array_elements(coalesce(v->'links','[]'::jsonb)) loop
   i:=p_values[(e->'cells'->>0)::integer+1];j:=p_values[(e->'cells'->>1)::integer+1];
   if (e->>'kind'='equal' and i<>j) or (e->>'kind'='consecutive' and abs(i-j)<>1) or (e->>'kind'='sum' and i+j<>(e->>'total')::integer) then return false;end if;
 end loop;
 for e in select value from jsonb_array_elements(coalesce(v->'paths','[]'::jsonb)) loop
   prior:=null;
   for cell in select value::text::integer from jsonb_array_elements(e) loop
    i:=p_values[cell+1];if prior is not null and prior>=i then return false;end if;prior:=i;
   end loop;
 end loop;
 return true;
exception when others then return false;
end;$$;

create or replace function numora_private.puzzle_valid(p_puzzle jsonb)
returns boolean language plpgsql immutable security invoker set search_path='' as $$
declare n integer;wall jsonb;solution integer[];
begin
 if p_puzzle is null or jsonb_typeof(p_puzzle)<>'object' or jsonb_typeof(p_puzzle->'size') is distinct from 'number' then return false;end if;
 n:=(p_puzzle->>'size')::integer;
 if n not between 5 and 10 or (p_puzzle->>'size')::numeric<>n or jsonb_typeof(p_puzzle->'difficulty') is distinct from 'string' or p_puzzle->>'difficulty' not in ('Easy','Medium','Hard') or jsonb_typeof(p_puzzle->'title') is distinct from 'string' or char_length(p_puzzle->>'title') not between 1 and 80 or jsonb_typeof(p_puzzle->'description') is distinct from 'string' or char_length(p_puzzle->>'description')>300 then return false;end if;
 if jsonb_typeof(p_puzzle->'rightWalls') is distinct from 'array' or jsonb_array_length(p_puzzle->'rightWalls')<>n*n or jsonb_typeof(p_puzzle->'bottomWalls') is distinct from 'array' or jsonb_array_length(p_puzzle->'bottomWalls')<>n*n then return false;end if;
 for wall in select value from jsonb_array_elements(p_puzzle->'rightWalls') union all select value from jsonb_array_elements(p_puzzle->'bottomWalls') loop
  if jsonb_typeof(wall)<>'boolean' then return false;end if;
 end loop;
 solution:=numora_private.int_array(p_puzzle->'solution',n*n,n,true);
 return numora_private.board_valid(p_puzzle,solution,true);
exception when others then return false;
end;$$;

create or replace function numora_private.party_notes_valid(p_puzzle jsonb,p_values integer[],p_notes jsonb)
returns boolean language plpgsql immutable security invoker set search_path='' as $$
declare i integer;n integer:=(p_puzzle->>'size')::integer;policy text:=coalesce(p_puzzle->>'notesRule','normal');v jsonb;
begin
 if not numora_private.notes_valid(p_notes,p_values,n) then return false;end if;
 for i in 0..n*n-1 loop
  v:=p_notes->i;
  if (numora_private.blocked_cell(p_puzzle,i) or policy='none') and jsonb_array_length(v)>0 then return false;end if;
  if policy='single' and jsonb_array_length(v)>1 then return false;end if;
 end loop;return true;
exception when others then return false;
end;$$;
revoke execute on function numora_private.blocked_cell(jsonb,integer),numora_private.party_cell_valid(jsonb,jsonb),numora_private.party_rules_valid(jsonb),numora_private.party_notes_valid(jsonb,integer[],jsonb) from public,anon,authenticated,service_role;

-- Score data is private and lives no longer than its room. A new match creates
-- a new identity and fresh score ledger; round archives keep their usual scope.
create table if not exists numora_private.room_matches (
 room_id uuid primary key references public.numora_rooms(id) on delete cascade,
 id uuid not null unique default gen_random_uuid(),
 mode text not null check(mode in ('classic','party')),
 total_rounds integer not null check(total_rounds in (3,5)),
 round_number integer not null default 1 check(round_number between 1 and 5),
 completed_rounds integer not null default 0 check(completed_rounds between 0 and 5),
 status text not null default 'setup' check(status in ('setup','running','finished')),
 double_finale boolean not null default false,
 party_version bigint not null default 0 check(party_version>=0),
 prepared_version bigint,
 applied_selection text check(applied_selection in ('mystery','choose')),
 applied_modifier text check(applied_modifier in ('standard','blackout','parity','twins','consecutive','forbidden','rising','sums')),
 applied_notes text check(applied_notes in ('normal','none','single')),
 created_at timestamptz not null default clock_timestamp(),
 check(round_number<=total_rounds and completed_rounds<=total_rounds),
 check(not double_finale or mode='party')
);
create table if not exists numora_private.match_members (
 match_id uuid not null references numora_private.room_matches(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 nickname text not null check(char_length(nickname) between 2 and 24),
 joined_round integer not null check(joined_round between 1 and 5),
 primary key(match_id,user_id)
);
create table if not exists numora_private.match_rounds (
 match_id uuid not null references numora_private.room_matches(id) on delete cascade,
 round_number integer not null check(round_number between 1 and 5),
 round_id uuid not null,
 primary key(match_id,round_number),unique(match_id,round_id)
);
create table if not exists numora_private.match_scores (
 match_id uuid not null references numora_private.room_matches(id) on delete cascade,
 round_number integer not null check(round_number between 1 and 5),
 user_id uuid not null references auth.users(id) on delete cascade,
 nickname text not null,
 placement integer check(placement between 1 and 8),
 points integer not null check(points between 0 and 10),
 elapsed_ms bigint check(elapsed_ms>=0),
 primary key(match_id,round_number,user_id)
);
create table if not exists numora_private.party_votes (
 room_id uuid not null references public.numora_rooms(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 round_id uuid not null,
 selection text not null check(selection in ('mystery','choose')),
 modifier text not null check(modifier in ('standard','blackout','parity','twins','consecutive','forbidden','rising','sums')),
 notes_rule text not null check(notes_rule in ('normal','none','single')),
 primary key(room_id,user_id)
);
alter table numora_private.room_matches enable row level security;
alter table numora_private.match_members enable row level security;
alter table numora_private.match_rounds enable row level security;
alter table numora_private.match_scores enable row level security;
alter table numora_private.party_votes enable row level security;
revoke all on numora_private.room_matches,numora_private.match_members,numora_private.match_rounds,numora_private.match_scores,numora_private.party_votes from public,anon,authenticated,service_role;

-- Preserve the vetted legacy behavior behind private owner-only helpers. Keep
-- public function identities unchanged so existing prepared RPC plans use the
-- new guards rather than retaining a renamed function's old implementation.
do $$
declare item text;v_name text;v_args text;v_old text;v_new text;
begin
 foreach item in array array['get_room|text','set_ready|text,boolean,uuid','start_room|text,uuid','save_progress|text,integer[],jsonb,uuid,bigint','submit_solution|text,integer[],jsonb,uuid,bigint','prepare_room_grid|uuid,text,uuid,text,jsonb','rematch_room|uuid,text,uuid,jsonb'] loop
  v_name:=split_part(item,'|',1);v_args:=split_part(item,'|',2);
  v_old:='numora_private.'||v_name||'('||v_args||')';v_new:='numora_private.'||v_name||'_before_matches('||v_args||')';
  if to_regprocedure(v_new) is null then
   execute replace(pg_get_functiondef(v_old::regprocedure),'FUNCTION numora_private.'||v_name||'(','FUNCTION numora_private.'||v_name||'_before_matches(');
  end if;
  execute 'revoke execute on function '||v_new||' from public,anon,authenticated,service_role';
 end loop;
end;$$;

create or replace function numora_private.party_resolution(p_room uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare r public.numora_rooms%rowtype;v_selection text;v_modifier text;v_notes text;host_selection text;host_modifier text;host_notes text;v_version bigint;
begin
 select * into r from public.numora_rooms where id=p_room;
 select party_version into v_version from numora_private.room_matches where room_id=p_room;
 select v.selection,v.modifier,v.notes_rule into host_selection,host_modifier,host_notes
  from numora_private.party_votes v join public.numora_players p using(room_id,user_id)
  where v.room_id=p_room and v.round_id=r.round_id and v.user_id=r.host_id and p.active and not p.is_spectator;
 select choice into v_selection from (
  select v.selection choice,count(*) votes from numora_private.party_votes v join public.numora_players p using(room_id,user_id)
  where v.room_id=p_room and v.round_id=r.round_id and p.active and not p.is_spectator group by v.selection
 ) choices order by votes desc,(choice=coalesce(host_selection,'choose')) desc,choice limit 1;
 v_selection:=coalesce(v_selection,'choose');
 select choice into v_modifier from (
  select v.modifier choice,count(*) votes from numora_private.party_votes v join public.numora_players p using(room_id,user_id)
  where v.room_id=p_room and v.round_id=r.round_id and v.selection='choose' and p.active and not p.is_spectator group by v.modifier
 ) choices order by votes desc,(choice=coalesce(host_modifier,'blackout')) desc,choice limit 1;
 v_modifier:=coalesce(v_modifier,'blackout');
 select choice into v_notes from (
  select v.notes_rule choice,count(*) votes from numora_private.party_votes v join public.numora_players p using(room_id,user_id)
  where v.room_id=p_room and v.round_id=r.round_id and p.active and not p.is_spectator group by v.notes_rule
 ) choices order by votes desc,(choice=coalesce(host_notes,'normal')) desc,choice limit 1;
 v_notes:=coalesce(v_notes,'normal');
 return jsonb_build_object('version',v_version,'selection',v_selection,'modifier',case when v_selection='choose' then v_modifier else null end,'notes_rule',v_notes);
end;$$;
revoke execute on function numora_private.party_resolution(uuid) from public,anon,authenticated,service_role;

create or replace function numora_private.match_snapshot(p_room uuid)
returns jsonb language sql security invoker set search_path='' as $$
 select jsonb_build_object('id',m.id,'mode',m.mode,'total_rounds',m.total_rounds,'round_number',m.round_number,
  'status',m.status,'double_finale',m.double_finale,'completed_rounds',m.completed_rounds,
  'standings',coalesce((select jsonb_agg(jsonb_build_object('user_id',s.user_id,'nickname',s.nickname,'points',s.points,'wins',s.wins,'rank',s.place) order by s.points desc,s.wins desc,s.user_id) from (
   select a.*,rank() over(order by a.points desc) place from (
    select u.user_id,u.nickname,coalesce(sum(v.points),0)::integer points,count(*) filter(where v.placement=1)::integer wins
    from numora_private.match_members u left join numora_private.match_scores v on v.match_id=u.match_id and v.user_id=u.user_id
    where u.match_id=m.id group by u.user_id,u.nickname
   ) a
  ) s),'[]'::jsonb))
 from numora_private.room_matches m where m.room_id=p_room;
$$;
revoke execute on function numora_private.match_snapshot(uuid) from public,anon,authenticated,service_role;

create or replace function numora_private.party_snapshot(p_room uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare m numora_private.room_matches%rowtype;r public.numora_rooms%rowtype;v jsonb;v_selection text;
begin
 select * into m from numora_private.room_matches where room_id=p_room;
 if not found or m.mode<>'party' then return null;end if;
 select * into r from public.numora_rooms where id=p_room;
 v:=numora_private.party_resolution(p_room);
 v_selection:=case when r.status<>'lobby' then coalesce(m.applied_selection,v->>'selection') else v->>'selection' end;
 return jsonb_build_object('version',m.party_version,'prepared',coalesce(m.prepared_version=m.party_version,false),'selection',v_selection,
  'modifier',case when r.status<>'lobby' then m.applied_modifier when v_selection='choose' then v->>'modifier' else null end,
  'notes_rule',case when r.status<>'lobby' then m.applied_notes when v_selection='choose' then v->>'notes_rule' else null end,
  'votes',coalesce((select jsonb_agg(jsonb_build_object('user_id',v.user_id,'selection',v.selection,'modifier',v.modifier,'notes_rule',v.notes_rule) order by v.user_id)
   from numora_private.party_votes v join public.numora_players p using(room_id,user_id)
   where v.room_id=p_room and v.round_id=r.round_id and p.active and not p.is_spectator),'[]'::jsonb));
end;$$;
revoke execute on function numora_private.party_snapshot(uuid) from public,anon,authenticated,service_role;

create or replace function numora_private.get_room(p_code text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v jsonb;r_id uuid;extras jsonb;
begin
 v:=numora_private.get_room_before_matches(p_code);r_id:=(v->'room'->>'id')::uuid;
 if v->'puzzle' is not null and v->'puzzle'<>'null'::jsonb then
  select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) into extras from numora_private.puzzles p,jsonb_each(p.data) where p.room_id=r_id and key in ('blocked','constraints','notesRule','partyModifier');
  v:=jsonb_set(v,'{puzzle}',(v->'puzzle')||extras);
 end if;
 if not exists(select 1 from numora_private.room_matches where room_id=r_id) then return v;end if;
 return v||jsonb_build_object('match',numora_private.match_snapshot(r_id),'party',numora_private.party_snapshot(r_id));
end;$$;

create or replace function numora_private.match_roster_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from numora_private.room_matches m where m.room_id=new.room_id and m.mode='classic' and m.status<>'setup'
   and not exists(select 1 from numora_private.match_members p where p.match_id=m.id and p.user_id=new.user_id)) then
  new.is_spectator:=true;new.ready:=false;new.resume_ready:=false;
 end if;
 return new;
end;$$;
revoke execute on function numora_private.match_roster_guard() from public,anon,authenticated,service_role;
drop trigger if exists numora_match_roster_guard on public.numora_players;
create trigger numora_match_roster_guard before insert or update on public.numora_players for each row execute function numora_private.match_roster_guard();

create or replace function numora_private.score_match_round()
returns trigger language plpgsql security definer set search_path='' as $$
declare m numora_private.room_matches%rowtype;added integer;multiplier integer;
begin
 if new.status<>'finished' or old.status='finished' then return new;end if;
 select * into m from numora_private.room_matches where room_id=new.id;
 if not found or m.status='finished' then return new;end if;
 insert into numora_private.match_rounds(match_id,round_number,round_id) values(m.id,m.round_number,new.round_id) on conflict do nothing;
 get diagnostics added=row_count;if added=0 then return new;end if;
 multiplier:=case when m.double_finale and m.round_number=m.total_rounds then 2 else 1 end;
 insert into numora_private.match_scores(match_id,round_number,user_id,nickname,placement,points,elapsed_ms)
 select m.id,m.round_number,p.user_id,p.nickname,case when p.finished_at is not null then p.place else null end,
  multiplier*case when p.finished_at is null then 0 when p.place=1 then 5 when p.place=2 then 3 when p.place=3 then 2 else 1 end,p.elapsed_ms
 from (
  select a.*,rank() over(order by elapsed_ms nulls last)::integer place from (
   select user_id,nickname,finished_at,elapsed_ms from public.numora_players where room_id=new.id and not is_spectator
   union all select user_id,nickname,finished_at,elapsed_ms from numora_private.room_kicks where room_id=new.id and round_id=new.round_id and was_participant
  ) a
 ) p join numora_private.match_members u on u.match_id=m.id and u.user_id=p.user_id
 on conflict do nothing;
 update numora_private.room_matches set completed_rounds=m.round_number,
  status=case when m.round_number=m.total_rounds then 'finished' else 'running' end where room_id=new.id;
 return new;
end;$$;
revoke execute on function numora_private.score_match_round() from public,anon,authenticated,service_role;
drop trigger if exists numora_score_match_round on public.numora_rooms;
create trigger numora_score_match_round after update of status on public.numora_rooms for each row execute function numora_private.score_match_round();

create or replace function numora_private.party_electorate_changed()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_room uuid;v_changed boolean:=false;
begin
 if tg_op='DELETE' then v_room:=old.room_id;v_changed:=old.active and not old.is_spectator;
 elsif tg_op='INSERT' then v_room:=new.room_id;v_changed:=new.active and not new.is_spectator;
 else v_room:=new.room_id;v_changed:=((old.active and not old.is_spectator) is distinct from (new.active and not new.is_spectator));end if;
 if v_changed and exists(select 1 from numora_private.room_matches m join public.numora_rooms r on r.id=m.room_id where r.id=v_room and m.mode='party' and r.status='lobby') then
  update numora_private.room_matches set party_version=party_version+1,prepared_version=null where room_id=v_room;
  update public.numora_players set ready=false where room_id=v_room and ready;
 end if;
 return null;
end;$$;
revoke execute on function numora_private.party_electorate_changed() from public,anon,authenticated,service_role;
drop trigger if exists numora_party_electorate_changed on public.numora_players;
create trigger numora_party_electorate_changed after insert or update of active,is_spectator or delete on public.numora_players for each row execute function numora_private.party_electorate_changed();

create or replace function numora_private.party_member_room(p_code text,p_round_id uuid)
returns public.numora_rooms language plpgsql security invoker set search_path='' as $$
declare r public.numora_rooms%rowtype;v_user uuid:=numora_private.require_user();
begin
 select * into r from public.numora_rooms where code=numora_private.normalized_code(p_code) for update;
 if not found then raise exception using errcode='P0002',message='This room has expired. Create or join another room.';end if;
 perform numora_private.lock_chat_room(p_code,r.id);
 if p_round_id is null or p_round_id<>r.round_id then raise exception using errcode='22023',message='This round has changed. Refresh the room and try again.';end if;
 if r.status<>'lobby' then raise exception using errcode='22023',message='Party voting is only available in the lobby.';end if;
 if not exists(select 1 from numora_private.room_matches where room_id=r.id and mode='party' and status<>'finished') then raise exception using errcode='22023',message='This room is not preparing a Party round.';end if;
 if not exists(select 1 from public.numora_players where room_id=r.id and user_id=v_user and active and not is_spectator) then raise exception using errcode='42501',message='Only players in the next round can vote for its challenge.';end if;
 return r;
end;$$;
revoke execute on function numora_private.party_member_room(text,uuid) from public,anon,authenticated,service_role;

create or replace function numora_private.vote_party(p_code text,p_round_id uuid,p_selection text,p_modifier text,p_notes_rule text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.numora_rooms%rowtype;v_user uuid:=numora_private.require_user();v_old numora_private.party_votes%rowtype;
begin
 r:=numora_private.party_member_room(p_code,p_round_id);
 if p_selection is null or p_selection not in ('mystery','choose') or p_modifier is null or p_modifier not in ('standard','blackout','parity','twins','consecutive','forbidden','rising','sums') or p_notes_rule is null or p_notes_rule not in ('normal','none','single') then
  raise exception using errcode='22023',message='Choose a Party challenge and a notes rule.';
 end if;
 select * into v_old from numora_private.party_votes where room_id=r.id and user_id=v_user;
 if found and v_old.round_id=r.round_id and v_old.selection=p_selection and v_old.modifier=p_modifier and v_old.notes_rule=p_notes_rule then return numora_private.get_room(r.code);end if;
 perform numora_private.rate_limit(v_user,'party_vote',60,60);
 insert into numora_private.party_votes(room_id,user_id,round_id,selection,modifier,notes_rule) values(r.id,v_user,r.round_id,p_selection,p_modifier,p_notes_rule)
 on conflict(room_id,user_id) do update set round_id=excluded.round_id,selection=excluded.selection,modifier=excluded.modifier,notes_rule=excluded.notes_rule;
 update numora_private.room_matches set party_version=party_version+1,prepared_version=null where room_id=r.id;
 update public.numora_players set ready=false where room_id=r.id;
 return numora_private.get_room(r.code);
end;$$;
create or replace function public.numora_vote_party(p_code text,p_round_id uuid,p_selection text,p_modifier text,p_notes_rule text)
returns jsonb language sql security invoker set search_path='' as $$select numora_private.vote_party(p_code,p_round_id,p_selection,p_modifier,p_notes_rule);$$;
create or replace function numora_private.get_party_context(p_code text,p_round_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.numora_rooms%rowtype;
begin r:=numora_private.party_member_room(p_code,p_round_id);return numora_private.party_resolution(r.id);end;$$;
create or replace function public.numora_get_party_context(p_code text,p_round_id uuid)
returns jsonb language sql security invoker set search_path='' as $$select numora_private.get_party_context(p_code,p_round_id);$$;
revoke execute on function public.numora_vote_party(text,uuid,text,text,text),numora_private.vote_party(text,uuid,text,text,text),public.numora_get_party_context(text,uuid),numora_private.get_party_context(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.numora_vote_party(text,uuid,text,text,text),numora_private.vote_party(text,uuid,text,text,text),public.numora_get_party_context(text,uuid),numora_private.get_party_context(text,uuid) to authenticated;

create or replace function numora_private.set_ready(p_code text,p_ready boolean,p_round_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.numora_rooms%rowtype;v_user uuid:=numora_private.require_user();
begin
 select * into r from public.numora_rooms where code=numora_private.normalized_code(p_code) for update;
 if found and coalesce(p_round_id,r.id)=r.round_id and p_ready and exists(select 1 from public.numora_players where room_id=r.id and user_id=v_user and active and not is_spectator) and exists(select 1 from numora_private.room_matches where room_id=r.id and mode='party' and prepared_version is distinct from party_version) then
  raise exception using errcode='P0001',message='Apply the current Party vote before getting ready.';
 end if;
 return numora_private.set_ready_before_matches(p_code,p_ready,p_round_id);
end;$$;

create or replace function numora_private.start_room(p_code text,p_round_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.numora_rooms%rowtype;m numora_private.room_matches%rowtype;v_user uuid:=numora_private.require_user();v_count integer;
begin
 select * into r from public.numora_rooms where code=numora_private.normalized_code(p_code) for update;
 if not found or r.host_id<>v_user or not exists(select 1 from public.numora_players where room_id=r.id and user_id=v_user and active) then raise exception using errcode='42501',message='Only the room host can start the race.';end if;
 if coalesce(p_round_id,r.id)<>r.round_id then raise exception using errcode='22023',message='This round has changed. Refresh the room and try again.';end if;
 if r.status<>'lobby' then return numora_private.get_room(r.code);end if;
 select * into m from numora_private.room_matches where room_id=r.id;
 if found then
  if m.status='finished' then raise exception using errcode='P0001',message='This match has finished. Start a new match.';end if;
  if m.mode='party' and m.prepared_version is distinct from m.party_version then raise exception using errcode='P0001',message='Apply the current Party vote before starting.';end if;
 end if;
 select count(*) into v_count from public.numora_players where room_id=r.id and active and not is_spectator;
 if v_count<2 then raise exception using errcode='P0001',message='Invite at least one other player before starting.';end if;
 if exists(select 1 from public.numora_players where room_id=r.id and active and not is_spectator and not ready) then raise exception using errcode='P0001',message='Wait until every player is ready.';end if;
 -- Explicitly-left players do not enter this round. Merely-away active players
 -- still count and must ready up or be removed through the existing host flow.
 update public.numora_players set is_spectator=true,ready=false,resume_ready=false where room_id=r.id and not active and not is_spectator;
 if m.id is not null then
  insert into numora_private.match_members(match_id,user_id,nickname,joined_round)
   select m.id,user_id,nickname,m.round_number from public.numora_players where room_id=r.id and active and not is_spectator
   on conflict(match_id,user_id) do update set nickname=excluded.nickname;
  update numora_private.room_matches set status='running' where room_id=r.id;
 end if;
 update public.numora_rooms set status='racing',starts_at=clock_timestamp()+interval '5 seconds',updated_at=clock_timestamp() where id=r.id;
 return numora_private.get_room(r.code);
end;$$;

create or replace function numora_private.save_progress(p_code text,p_values integer[],p_notes jsonb,p_round_id uuid,p_pause_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.numora_rooms%rowtype;p jsonb;v_user uuid:=numora_private.require_user();
begin
 select * into r from public.numora_rooms where code=numora_private.normalized_code(p_code) for update;
 if found and exists(select 1 from public.numora_players where room_id=r.id and user_id=v_user and active and not is_spectator and finished_at is null and given_up_at is null) then
  select data into p from numora_private.puzzles where room_id=r.id;
  if (p?'notesRule' or p?'blocked') and coalesce(p_round_id,r.id)=r.round_id and coalesce(p_pause_version,0)=r.pause_version and r.status='racing' and r.starts_at<=clock_timestamp() and not numora_private.party_notes_valid(p,p_values,p_notes) then raise exception using errcode='22023',message='Notes must follow this round’s notes rule and keep blocked cells empty.';end if;
 end if;
 return numora_private.save_progress_before_matches(p_code,p_values,p_notes,p_round_id,p_pause_version);
end;$$;

create or replace function numora_private.submit_solution(p_code text,p_values integer[],p_notes jsonb,p_round_id uuid,p_pause_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.numora_rooms%rowtype;p jsonb;v_user uuid:=numora_private.require_user();v jsonb;
begin
 select * into r from public.numora_rooms where code=numora_private.normalized_code(p_code) for update;
 if found and exists(select 1 from public.numora_players where room_id=r.id and user_id=v_user and active and not is_spectator and finished_at is null and given_up_at is null) then
  select data into p from numora_private.puzzles where room_id=r.id;
  if (p?'notesRule' or p?'blocked') and coalesce(p_round_id,r.id)=r.round_id and coalesce(p_pause_version,0)=r.pause_version and r.status='racing' and r.starts_at<=clock_timestamp() and not numora_private.party_notes_valid(p,p_values,p_notes) then raise exception using errcode='22023',message='Notes must follow this round’s notes rule and keep blocked cells empty.';end if;
 end if;
 v:=numora_private.submit_solution_before_matches(p_code,p_values,p_notes,p_round_id,p_pause_version);
 if p?'blocked' then
  update public.numora_players set progress_count=(select count(*) from generate_series(0,r.size*r.size-1) i where (p->'givens'->>i)::integer=0 and not numora_private.blocked_cell(p,i)) where room_id=r.id and user_id=v_user and finished_at is not null;
 end if;
 return numora_private.get_room(p_code);
end;$$;

create or replace function numora_private.create_match_room(p_host_id uuid,p_nickname text,p_puzzle jsonb,p_mode text,p_rounds integer,p_double_finale boolean)
returns text language plpgsql security definer set search_path='' as $$
declare v_code text;v_room uuid;
begin
 if p_mode is null or p_mode not in ('quick','classic','party') or p_rounds is null or p_rounds not in (3,5) or p_double_finale is null or (p_double_finale and p_mode<>'party') then raise exception using errcode='22023',message='Choose Quick race, Classic or Party, and a three- or five-round match.';end if;
 if coalesce(p_puzzle->>'partyModifier','standard')<>'standard' or coalesce(p_puzzle->>'notesRule','normal')<>'normal' or p_puzzle?'blocked' or p_puzzle?'constraints' then raise exception using errcode='22023',message='Create the lobby before preparing its Party challenge.';end if;
 v_code:=numora_private.create_room(p_host_id,p_nickname,p_puzzle);
 if p_mode<>'quick' then
  select id into v_room from public.numora_rooms where code=v_code;
  insert into numora_private.room_matches(room_id,mode,total_rounds,double_finale) values(v_room,p_mode,p_rounds,p_double_finale);
 end if;
 return v_code;
end;$$;
create or replace function public.numora_create_match_room(p_host_id uuid,p_nickname text,p_puzzle jsonb,p_mode text,p_rounds integer,p_double_finale boolean)
returns text language sql security invoker set search_path='' as $$select numora_private.create_match_room(p_host_id,p_nickname,p_puzzle,p_mode,p_rounds,p_double_finale);$$;
revoke execute on function public.numora_create_match_room(uuid,text,jsonb,text,integer,boolean),numora_private.create_match_room(uuid,text,jsonb,text,integer,boolean) from public,anon,authenticated,service_role;
grant execute on function public.numora_create_match_room(uuid,text,jsonb,text,integer,boolean),numora_private.create_match_room(uuid,text,jsonb,text,integer,boolean) to service_role;

create or replace function numora_private.prepare_match_grid(p_host_id uuid,p_code text,p_round_id uuid,p_phase text,p_puzzle jsonb,p_party_version bigint default null,p_new_match boolean default false)
returns text language plpgsql security definer set search_path='' as $$
declare r public.numora_rooms%rowtype;m numora_private.room_matches%rowtype;v jsonb;v_code text;v_next uuid;v_modifier text;v_notes text;
begin
 select * into r from public.numora_rooms where code=numora_private.normalized_code(p_code) for update;
 if not found or p_host_id is null or r.host_id<>p_host_id or not exists(select 1 from public.numora_players where room_id=r.id and user_id=p_host_id and active) then raise exception using errcode='42501',message='Only the room host can choose the final grid.';end if;
 perform numora_private.assert_live_room(r.id);
 if p_round_id is null or r.round_id<>p_round_id then raise exception using errcode='22023',message='This round has changed. Refresh the room and try again.';end if;
 if p_new_match is null then raise exception using errcode='22023',message='Choose whether to start a new match.';end if;
 select * into m from numora_private.room_matches where room_id=r.id;
 if not found then
  if p_new_match then raise exception using errcode='22023',message='This room is a Quick race.';end if;
  return numora_private.prepare_room_grid_before_matches(p_host_id,p_code,p_round_id,p_phase,p_puzzle);
 end if;
 if p_phase is null or p_phase not in ('lobby','finished') or p_phase<>r.status then raise exception using errcode='22023',message='Grid choice has moved to a different phase. Refresh the room and try again.';end if;
 if m.status='finished' then
  if not p_new_match or r.status<>'finished' then raise exception using errcode='P0001',message='This match has finished. Start a new match.';end if;
 elsif p_new_match then raise exception using errcode='P0001',message='Finish this match before starting a new match.';
 end if;
 if m.mode='party' and p_phase='lobby' then
  v:=numora_private.party_resolution(r.id);
  if p_party_version is null or p_party_version<>m.party_version then raise exception using errcode='22023',message='The Party vote has changed. Apply the latest choice.';end if;
  v_modifier:=p_puzzle->>'partyModifier';v_notes:=coalesce(p_puzzle->>'notesRule','normal');
  if v_modifier is null or v_modifier not in ('standard','blackout','parity','twins','consecutive','forbidden','rising','sums') or v_notes is distinct from v->>'notes_rule' or ((v->>'selection')='choose' and v_modifier is distinct from v->>'modifier') or ((v->>'selection')='mystery' and v_modifier='standard') then raise exception using errcode='22023',message='The generated puzzle does not match the Party vote.';end if;
 else
  if coalesce(p_puzzle->>'partyModifier','standard')<>'standard' or coalesce(p_puzzle->>'notesRule','normal')<>'normal' or p_puzzle?'blocked' or p_puzzle?'constraints' then raise exception using errcode='22023',message='Prepare this round’s challenge from its lobby vote.';end if;
 end if;
 if p_new_match then delete from numora_private.room_matches where room_id=r.id;end if;
 v_code:=numora_private.prepare_room_grid_before_matches(p_host_id,p_code,p_round_id,p_phase,p_puzzle);
 select round_id into v_next from public.numora_rooms where id=r.id;
 if p_new_match then
  insert into numora_private.room_matches(room_id,mode,total_rounds,double_finale) values(r.id,m.mode,m.total_rounds,m.double_finale);
  delete from numora_private.party_votes where room_id=r.id;
 elsif p_phase='finished' then
  update numora_private.room_matches set round_number=round_number+1,party_version=0,prepared_version=null,applied_selection=null,applied_modifier=null,applied_notes=null where room_id=r.id;
  delete from numora_private.party_votes where room_id=r.id;
 elsif m.mode='party' then
  update numora_private.party_votes set round_id=v_next where room_id=r.id;
  update numora_private.room_matches set prepared_version=party_version,applied_selection=v->>'selection',applied_modifier=v_modifier,applied_notes=v_notes where room_id=r.id;
 end if;
 return v_code;
end;$$;
create or replace function public.numora_prepare_match_grid(p_host_id uuid,p_code text,p_round_id uuid,p_phase text,p_puzzle jsonb,p_party_version bigint default null,p_new_match boolean default false)
returns text language sql security invoker set search_path='' as $$select numora_private.prepare_match_grid(p_host_id,p_code,p_round_id,p_phase,p_puzzle,p_party_version,p_new_match);$$;
revoke execute on function public.numora_prepare_match_grid(uuid,text,uuid,text,jsonb,bigint,boolean),numora_private.prepare_match_grid(uuid,text,uuid,text,jsonb,bigint,boolean) from public,anon,authenticated,service_role;
grant execute on function public.numora_prepare_match_grid(uuid,text,uuid,text,jsonb,bigint,boolean),numora_private.prepare_match_grid(uuid,text,uuid,text,jsonb,bigint,boolean) to service_role;

-- Legacy trusted entry points also honor the match boundary; a cached older
-- frontend cannot silently advance an already-complete match or skip Party votes.
create or replace function numora_private.prepare_room_grid(p_host_id uuid,p_code text,p_round_id uuid,p_phase text,p_puzzle jsonb)
returns text language plpgsql security definer set search_path='' as $$
begin return numora_private.prepare_match_grid(p_host_id,p_code,p_round_id,p_phase,p_puzzle,null,false);end;$$;
create or replace function numora_private.rematch_room(p_host_id uuid,p_code text,p_round_id uuid,p_puzzle jsonb)
returns text language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from numora_private.room_matches m join public.numora_rooms r on r.id=m.room_id where r.code=numora_private.normalized_code(p_code)) then
  return numora_private.prepare_match_grid(p_host_id,p_code,p_round_id,'finished',p_puzzle,null,false);
 end if;
 return numora_private.rematch_room_before_matches(p_host_id,p_code,p_round_id,p_puzzle);
end;$$;
notify pgrst,'reload schema';
