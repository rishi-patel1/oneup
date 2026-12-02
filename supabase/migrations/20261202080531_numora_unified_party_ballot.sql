-- One ballot describes the entire Party round. Keep the legacy Party snapshot
-- unchanged; newer clients read grid choices from an additive root sidecar.
do $$
declare v_upgrade boolean;
begin
 v_upgrade:=not exists(select 1 from information_schema.columns where table_schema='numora_private' and table_name='party_votes' and column_name='size');
 alter table numora_private.party_votes add column if not exists size integer;
 alter table numora_private.party_votes add column if not exists difficulty text;
 if v_upgrade then
  update numora_private.party_votes v set size=r.size,difficulty=r.difficulty
   from public.numora_rooms r where r.id=v.room_id;
  update numora_private.party_votes set size=6,difficulty='Medium',modifier='blackout',notes_rule='normal' where selection='mystery';
 end if;
 alter table numora_private.party_votes alter column size set not null;
 alter table numora_private.party_votes alter column difficulty set not null;
 if not exists(select 1 from pg_constraint where conrelid='numora_private.party_votes'::regclass and conname='numora_party_vote_size') then
  alter table numora_private.party_votes add constraint numora_party_vote_size check(size between 5 and 10);
 end if;
 if not exists(select 1 from pg_constraint where conrelid='numora_private.party_votes'::regclass and conname='numora_party_vote_difficulty') then
  alter table numora_private.party_votes add constraint numora_party_vote_difficulty check(difficulty in ('Easy','Medium','Hard'));
 end if;
 -- Run the legacy-data transition once. Replaying migrations must preserve
 -- complete ballots, prepared grids, readiness, and running matches.
 if v_upgrade then
  update numora_private.room_matches m set party_version=party_version+1,prepared_version=null
   from public.numora_rooms r where r.id=m.room_id and m.mode='party' and r.status='lobby';
  update public.numora_players p set ready=false,grid_vote_size=null,grid_vote_difficulty=null,grid_vote_phase=null,grid_vote_round_id=null
   from numora_private.room_matches m where m.room_id=p.room_id and m.mode='party';
 end if;
end;$$;

create or replace function numora_private.party_resolution(p_room uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare r public.numora_rooms%rowtype;v_version bigint;winner record;
begin
 select * into r from public.numora_rooms where id=p_room;
 select party_version into v_version from numora_private.room_matches where room_id=p_room;
 -- Mystery is a single choice, regardless of old retained form values. The
 -- host breaks a tie only when their complete ballot belongs to a tied group.
 select selection,size,difficulty,modifier,notes_rule into winner from (
  select v.selection,
   case when v.selection='mystery' then 6 else v.size end size,
   case when v.selection='mystery' then 'Medium' else v.difficulty end difficulty,
   case when v.selection='mystery' then 'blackout' else v.modifier end modifier,
   case when v.selection='mystery' then 'normal' else v.notes_rule end notes_rule,
   count(*) votes,bool_or(v.user_id=r.host_id) host_vote
  from numora_private.party_votes v join public.numora_players p using(room_id,user_id)
  where v.room_id=p_room and v.round_id=r.round_id and p.active and not p.is_spectator
  group by 1,2,3,4,5
 ) ballots order by votes desc,host_vote desc,selection,size,
   case difficulty when 'Easy' then 0 when 'Medium' then 1 else 2 end,modifier,notes_rule limit 1;
 if not found then
  return jsonb_build_object('ballot_version',2,'version',v_version,'selection','choose','size',r.size,'difficulty',r.difficulty,'modifier','blackout','notes_rule','normal');
 end if;
 return jsonb_build_object('ballot_version',2,'version',v_version,'selection',winner.selection,
  'size',case when winner.selection='choose' then winner.size else null end,
  'difficulty',case when winner.selection='choose' then winner.difficulty else null end,
  'modifier',case when winner.selection='choose' then winner.modifier else null end,
  'notes_rule',case when winner.selection='choose' then winner.notes_rule else null end);
end;$$;

create or replace function numora_private.party_ballot_snapshot(p_room uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare r public.numora_rooms%rowtype;v jsonb;
begin
 if not exists(select 1 from numora_private.room_matches where room_id=p_room and mode='party') then return null;end if;
 select * into r from public.numora_rooms where id=p_room;
 v:=numora_private.party_resolution(p_room);
 return jsonb_build_object('version',2,
  'size',case when r.status='lobby' then v->'size' else to_jsonb(r.size) end,
  'difficulty',case when r.status='lobby' then v->'difficulty' else to_jsonb(r.difficulty) end,
  'votes',coalesce((select jsonb_agg(jsonb_build_object('user_id',v.user_id,'size',v.size,'difficulty',v.difficulty) order by v.user_id)
    from numora_private.party_votes v join public.numora_players p using(room_id,user_id)
    where v.room_id=p_room and v.round_id=r.round_id and p.active and not p.is_spectator),'[]'::jsonb));
end;$$;
revoke execute on function numora_private.party_ballot_snapshot(uuid) from public,anon,authenticated,service_role;

create or replace function numora_private.vote_round(p_code text,p_round_id uuid,p_selection text,p_size integer,p_difficulty text,p_modifier text,p_notes_rule text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.numora_rooms%rowtype;v_user uuid:=numora_private.require_user();v_old numora_private.party_votes%rowtype;
begin
 r:=numora_private.party_member_room(p_code,p_round_id);
 if p_selection is null or p_selection not in ('mystery','choose') then
  raise exception using errcode='22023',message='Choose a round setup or Mystery.';
 end if;
 if p_selection='mystery' then
  p_size:=6;p_difficulty:='Medium';p_modifier:='blackout';p_notes_rule:='normal';
 elsif p_size is null or p_size not between 5 and 10 or p_difficulty is null or p_difficulty not in ('Easy','Medium','Hard') or p_modifier is null or p_modifier not in ('standard','blackout','parity','twins','consecutive','forbidden','rising','sums') or p_notes_rule is null or p_notes_rule not in ('normal','none','single') then
  raise exception using errcode='22023',message='Choose a grid size from 5 to 10, a difficulty, a Party challenge and a notes rule.';
 end if;
 select * into v_old from numora_private.party_votes where room_id=r.id and user_id=v_user;
 if found and v_old.round_id=r.round_id and v_old.selection=p_selection and v_old.size=p_size and v_old.difficulty=p_difficulty and v_old.modifier=p_modifier and v_old.notes_rule=p_notes_rule then return numora_private.get_room(r.code);end if;
 perform numora_private.rate_limit(v_user,'party_vote',60,60);
 insert into numora_private.party_votes(room_id,user_id,round_id,selection,size,difficulty,modifier,notes_rule)
 values(r.id,v_user,r.round_id,p_selection,p_size,p_difficulty,p_modifier,p_notes_rule)
 on conflict(room_id,user_id) do update set round_id=excluded.round_id,selection=excluded.selection,size=excluded.size,difficulty=excluded.difficulty,modifier=excluded.modifier,notes_rule=excluded.notes_rule;
 update numora_private.room_matches set party_version=party_version+1,prepared_version=null where room_id=r.id;
 update public.numora_players set ready=false where room_id=r.id;
 return numora_private.get_room(r.code);
end;$$;
create or replace function public.numora_vote_round(p_code text,p_round_id uuid,p_selection text,p_size integer,p_difficulty text,p_modifier text,p_notes_rule text)
returns jsonb language sql security invoker set search_path='' as $$
 select numora_private.vote_round(p_code,p_round_id,p_selection,p_size,p_difficulty,p_modifier,p_notes_rule);
$$;
revoke execute on function public.numora_vote_round(text,uuid,text,integer,text,text,text),numora_private.vote_round(text,uuid,text,integer,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.numora_vote_round(text,uuid,text,integer,text,text,text),numora_private.vote_round(text,uuid,text,integer,text,text,text) to authenticated;

-- Cached clients still submit one ordinary ballot, using the current grid.
create or replace function numora_private.vote_party(p_code text,p_round_id uuid,p_selection text,p_modifier text,p_notes_rule text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.numora_rooms%rowtype;
begin
 r:=numora_private.party_member_room(p_code,p_round_id);
 if p_modifier is null or p_modifier not in ('standard','blackout','parity','twins','consecutive','forbidden','rising','sums') or p_notes_rule is null or p_notes_rule not in ('normal','none','single') then
  raise exception using errcode='22023',message='Choose a Party challenge and a notes rule.';
 end if;
 return numora_private.vote_round(p_code,p_round_id,p_selection,r.size,r.difficulty,p_modifier,p_notes_rule);
end;$$;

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
 return v||jsonb_build_object('match',numora_private.match_snapshot(r_id),'party',numora_private.party_snapshot(r_id),'party_ballot',numora_private.party_ballot_snapshot(r_id));
end;$$;

create or replace function numora_private.prepare_room_grid_before_matches(p_host_id uuid,p_code text,p_round_id uuid,p_phase text,p_puzzle jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare r public.numora_rooms%rowtype; v_now timestamptz; v_results jsonb; v_size integer; v_difficulty text;
begin
  select * into r from public.numora_rooms where code=numora_private.normalized_code(p_code) for update;
  if not found or p_host_id is null or r.host_id <> p_host_id or
    not exists(select 1 from public.numora_players where room_id=r.id and user_id=p_host_id) then
    raise exception using errcode='42501', message='Only the room host can choose the final grid.';
  end if;
  if p_round_id is null or p_round_id <> r.round_id then
    raise exception using errcode='22023', message='This round has changed. Refresh the room and try again.';
  end if;
  if p_phase is null or p_phase not in ('lobby','finished') or r.status <> p_phase then
    raise exception using errcode='22023', message='Grid choice has moved to a different phase. Refresh the room and try again.';
  end if;
  if r.status='finished' and (r.starts_at is null or
    exists(select 1 from public.numora_players where room_id=r.id and not is_spectator and finished_at is null and given_up_at is null)) then
    raise exception using errcode='P0001', message='Wait until every player has finished or given up before choosing the next grid.';
  end if;
  if not numora_private.puzzle_valid(p_puzzle) then
    raise exception using errcode='22023', message='The generated puzzle failed its integrity checks.';
  end if;
  v_size:=(p_puzzle->>'size')::integer;
  v_difficulty:=p_puzzle->>'difficulty';
  perform numora_private.rate_limit(p_host_id,'grid_choice',10,600);
  v_now:=clock_timestamp();
  if r.status='finished' then
    perform numora_private.archive_room_round(r.id);
  end if;
  update numora_private.puzzles set data=p_puzzle where room_id=r.id;
  update numora_private.progress set values=numora_private.int_array(p_puzzle->'givens',v_size*v_size,v_size,true),
    notes=numora_private.empty_notes(v_size*v_size),updated_at=v_now where room_id=r.id;
  update public.numora_players set is_spectator=false,ready=false,resume_ready=false,progress_count=0,finished_at=null,given_up_at=null,elapsed_ms=null,
    grid_vote_size=null,grid_vote_difficulty=null,grid_vote_phase=null,grid_vote_round_id=null where room_id=r.id;
  -- Changing even a lobby grid retires its token, invalidating delayed readiness/start requests.
  update public.numora_rooms set round_id=gen_random_uuid(),status='lobby',size=case when p_phase='lobby' and exists(select 1 from numora_private.room_matches m where m.room_id=r.id and m.mode='party') and numora_private.party_resolution(r.id)->>'selection'='mystery' then 6 else v_size end,
    difficulty=case when p_phase='lobby' and exists(select 1 from numora_private.room_matches m where m.room_id=r.id and m.mode='party') and numora_private.party_resolution(r.id)->>'selection'='mystery' then 'Medium' else v_difficulty end,
    starts_at=null,paused_at=null,resumes_at=null,paused_ms=0,pause_id=null,pause_version=0,updated_at=v_now where id=r.id;
  return r.code;
end;
$$;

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
  if v_modifier is null or v_modifier not in ('standard','blackout','parity','twins','consecutive','forbidden','rising','sums') or v_notes not in ('normal','none','single') or
    ((v->>'selection')='choose' and (v_modifier is distinct from v->>'modifier' or v_notes is distinct from v->>'notes_rule' or p_puzzle->>'size' is distinct from v->>'size' or p_puzzle->>'difficulty' is distinct from v->>'difficulty')) or
    ((v->>'selection')='mystery' and v_modifier='standard') then raise exception using errcode='22023',message='The generated puzzle does not match the Party vote.';end if;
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
 -- Reveal the actual Mystery grid atomically with the shared countdown. It
 -- has remained solely in the private puzzle while everyone was readying up.
 update public.numora_rooms set status='racing',starts_at=clock_timestamp()+interval '5 seconds',updated_at=clock_timestamp(),
  size=case when m.mode='party' and m.applied_selection='mystery' then (select (data->>'size')::integer from numora_private.puzzles where room_id=r.id) else r.size end,
  difficulty=case when m.mode='party' and m.applied_selection='mystery' then (select data->>'difficulty' from numora_private.puzzles where room_id=r.id) else r.difficulty end
  where id=r.id;
 return numora_private.get_room(r.code);
end;$$;

create or replace function numora_private.vote_grid(p_code text,p_round_id uuid,p_phase text,p_size integer,p_difficulty text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_user uuid := numora_private.require_user(); r public.numora_rooms%rowtype;
begin
  -- All race mutations acquire the room lock before player rows.
  select * into r from public.numora_rooms where code=numora_private.normalized_code(p_code) for update;
  if not found or not exists(select 1 from public.numora_players where room_id=r.id and user_id=v_user and active) then
    raise exception using errcode='42501', message='Join this room before voting for a grid.';
  end if;
  if p_round_id is null or p_round_id <> r.round_id then
    raise exception using errcode='22023', message='This round has changed. Refresh the room and try again.';
  end if;
  if p_phase is null or p_phase not in ('lobby','finished') or r.status <> p_phase then
    raise exception using errcode='22023', message='Grid voting has moved to a different phase. Refresh the room and try again.';
  end if;
  if not ((p_size is null and p_difficulty is null) or
    (p_size is not null and p_difficulty is not null and p_size between 5 and 10 and p_difficulty in ('Easy','Medium','Hard'))) then
    raise exception using errcode='22023', message='Choose a grid size from 5 to 10 and Easy, Medium, or Hard.';
  end if;
  if exists(select 1 from numora_private.room_matches where room_id=r.id and mode='party') then
    raise exception using errcode='22023',message='Use the single round vote to choose the Party grid and challenge together.';
  end if;
  perform numora_private.rate_limit(v_user,'grid_vote',60,60);
  update public.numora_players set grid_vote_size=p_size,grid_vote_difficulty=p_difficulty,
    grid_vote_phase=case when p_size is null then null else p_phase end,
    grid_vote_round_id=case when p_size is null then null else r.round_id end,last_seen_at=clock_timestamp()
    where room_id=r.id and user_id=v_user;
  -- A vote cannot change the selected board, readiness, or any player's progress.
  return numora_private.get_room(r.code);
end;
$$;

create or replace function numora_private.join_room(p_code text, p_nickname text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_user uuid := numora_private.require_user(); v_name text; r public.numora_rooms%rowtype; v_puzzle jsonb;v_size integer;
begin
  v_name := numora_private.checked_nickname(p_nickname);
  perform numora_private.rate_limit(v_user,'join',30,60);
  select * into r from public.numora_rooms where code=numora_private.normalized_code(p_code) for update;
  if not found then return jsonb_build_object('error','Room not found. Check the code and try again.','code','ROOM_NOT_FOUND'); end if;
  if r.last_activity_at <= clock_timestamp()-interval '24 hours' then
    return jsonb_build_object('error','This room has expired. Create or join another room.','code','ROOM_EXPIRED');
  end if;
  if exists(select 1 from numora_private.room_kicks where room_id=r.id and user_id=v_user) then
    raise exception using errcode='42501', message='You were removed from this room by the host.';
  end if;
  if exists(select 1 from public.numora_players where room_id=r.id and user_id=v_user) then
    perform numora_private.settle_room_pause(r.id);
    select * into r from public.numora_rooms where id=r.id;
    if r.paused_at is not null and exists(select 1 from public.numora_players where room_id=r.id and user_id=v_user and not active and not is_spectator and finished_at is null and given_up_at is null) then
      -- Membership changed: require fresh consent and invalidate any old in-flight votes.
      update public.numora_players set resume_ready=false where room_id=r.id;
      update public.numora_rooms set pause_id=gen_random_uuid(),resumes_at=null,
        pause_version=pause_version+1,updated_at=clock_timestamp() where id=r.id;
    end if;
    update public.numora_players set active=true,last_seen_at=clock_timestamp() where room_id=r.id and user_id=v_user;
    perform numora_private.reconcile_room_resume(r.id);
    return numora_private.get_room(r.code);
  end if;
  if (select count(*) from public.numora_players where room_id=r.id) >= 8 then
    return jsonb_build_object('error','This room is full. A room can have up to eight players.','code','ROOM_FULL');
  end if;
  begin
    insert into public.numora_players(room_id,user_id,nickname,is_spectator) values(r.id,v_user,v_name,r.status <> 'lobby');
  exception when unique_violation then
    return jsonb_build_object('error','That nickname is already in use in this room.','code','NICKNAME_TAKEN');
  end;
  select data into v_puzzle from numora_private.puzzles where room_id=r.id;
  -- A prepared Mystery lobby exposes only placeholder settings in its public
  -- room row. Initialize private progress using the actual private board size.
  v_size:=(v_puzzle->>'size')::integer;
  insert into numora_private.progress(room_id,user_id,values,notes)
    values(r.id,v_user,numora_private.int_array(v_puzzle->'givens',v_size*v_size,v_size,true),numora_private.empty_notes(v_size*v_size));
  return numora_private.get_room(r.code);
end;
$$;

notify pgrst,'reload schema';
