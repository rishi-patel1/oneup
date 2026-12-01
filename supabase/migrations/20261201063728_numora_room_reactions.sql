-- Reactions are short-lived room events, never board data or round history.
create table if not exists numora_private.room_reactions (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.numora_rooms(id) on delete cascade,
  round_id uuid not null,
  client_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  nickname text not null,
  target_id uuid not null references auth.users(id) on delete cascade,
  target_nickname text not null,
  kind text not null check(kind in ('snail','thinking','tea','goose','popcorn','hype')),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  unique(room_id,user_id,client_id),
  check(user_id <> target_id),
  check(expires_at=created_at+interval '6 seconds')
);
create index if not exists numora_reactions_feed on numora_private.room_reactions(room_id,round_id,expires_at desc,id desc);
create index if not exists numora_reactions_sender on numora_private.room_reactions(room_id,user_id,created_at desc);
create index if not exists numora_reactions_expiry on numora_private.room_reactions(created_at,id);
alter table numora_private.room_reactions enable row level security;
revoke all on numora_private.room_reactions from public,anon,authenticated,service_role;

create or replace function numora_private.publish_room_reaction()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.numora_rooms set last_activity_at=clock_timestamp() where id=new.room_id;
  -- Only an invalidation is broadcast; the authenticated RPC supplies identity
  -- and text. A client-sent broadcast can never impersonate a room reaction.
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    execute 'select realtime.send($1,$2,$3,$4)'
      using jsonb_build_object('room_id',new.room_id,'round_id',new.round_id),
        'room-reactions','numora-room:'||new.room_id::text,true;
  end if;
  return new;
end;
$$;
revoke execute on function numora_private.publish_room_reaction() from public,anon,authenticated,service_role;
drop trigger if exists numora_publish_room_reaction on numora_private.room_reactions;
create trigger numora_publish_room_reaction after insert on numora_private.room_reactions
  for each row execute function numora_private.publish_room_reaction();

-- Callers retain the room lock throughout authorization, cooldown and insert.
create or replace function numora_private.lock_reaction_room(p_code text,p_room_id uuid,p_round_id uuid)
returns public.numora_rooms language plpgsql security invoker set search_path='' as $$
declare r public.numora_rooms%rowtype;
begin
  r := numora_private.lock_chat_room(p_code,p_room_id);
  if p_round_id is null or r.round_id <> p_round_id then
    raise exception using errcode='22023',message='This round has changed. Refresh the room and try again.';
  end if;
  return r;
end;
$$;
revoke execute on function numora_private.lock_reaction_room(text,uuid,uuid) from public,anon,authenticated,service_role;

create or replace function numora_private.room_reactions_snapshot(p_room uuid,p_round uuid,p_user uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_now timestamptz := clock_timestamp(); v_next timestamptz;
begin
  select max(created_at)+interval '4 seconds' into v_next
    from numora_private.room_reactions where room_id=p_room and user_id=p_user;
  return jsonb_build_object('room_id',p_room,'round_id',p_round,'server_now',v_now,
    'next_allowed_at',case when v_next>v_now then v_next else null end,
    'reactions',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'client_id',m.client_id,
      'user_id',m.user_id,'nickname',m.nickname,'target_id',m.target_id,'target_nickname',m.target_nickname,
      'kind',m.kind,'created_at',m.created_at,'expires_at',m.expires_at) order by m.created_at,m.id)
      from(select * from numora_private.room_reactions
        where room_id=p_room and round_id=p_round and expires_at>v_now and created_at<=v_now
        order by created_at desc,id desc limit 12)m),'[]'::jsonb));
end;
$$;
revoke execute on function numora_private.room_reactions_snapshot(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create or replace function numora_private.get_room_reactions(p_code text,p_room_id uuid,p_round_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform numora_private.lock_reaction_room(p_code,p_room_id,p_round_id);
  return numora_private.room_reactions_snapshot(p_room_id,p_round_id,numora_private.require_user());
end;
$$;

create or replace function numora_private.send_room_reaction(p_code text,p_room_id uuid,p_round_id uuid,p_client_id uuid,p_target_id uuid,p_kind text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_user uuid := numora_private.require_user(); r public.numora_rooms%rowtype;
  v_sender public.numora_players%rowtype; v_target public.numora_players%rowtype;
  v_existing numora_private.room_reactions%rowtype;
  v_now timestamptz; v_last timestamptz;
begin
  r := numora_private.lock_reaction_room(p_code,p_room_id,p_round_id);
  if p_client_id is null then
    raise exception using errcode='22023',message='A reaction retry ID is required.';
  end if;
  if p_kind is null or p_kind not in ('snail','thinking','tea','goose','popcorn','hype') then
    raise exception using errcode='22023',message='Choose one of the available reactions.';
  end if;
  -- Nonce retries never emit another event or consume cooldown. Room and round
  -- authorization still run first, including after removal or room expiry.
  select * into v_existing from numora_private.room_reactions
    where room_id=p_room_id and user_id=v_user and client_id=p_client_id;
  if found then
    if v_existing.round_id<>p_round_id or v_existing.target_id is distinct from p_target_id or v_existing.kind<>p_kind then
      raise exception using errcode='22023',message='This reaction retry does not match the original reaction.';
    end if;
    return numora_private.room_reactions_snapshot(p_room_id,p_round_id,v_user);
  end if;
  v_now := clock_timestamp();
  if r.status<>'racing' or r.starts_at is null or r.starts_at>v_now then
    raise exception using errcode='22023',message='Reactions are available after this race starts.';
  end if;
  if r.paused_at is not null or (r.resumes_at is not null and r.resumes_at>v_now) then
    raise exception using errcode='22023',message='Reactions are paused until everyone resumes.';
  end if;
  select * into v_sender from public.numora_players where room_id=r.id and user_id=v_user and active;
  if not (v_sender.is_spectator or v_sender.finished_at is not null or v_sender.given_up_at is not null) then
    raise exception using errcode='42501',message='Finish or give up your puzzle before sending spectator reactions.';
  end if;
  select * into v_target from public.numora_players
    where room_id=r.id and user_id=p_target_id and user_id<>v_user and active and not is_spectator
      and finished_at is null and given_up_at is null;
  if not found then
    raise exception using errcode='22023',message='Choose another player who is still solving this round.';
  end if;
  select max(created_at) into v_last from numora_private.room_reactions where room_id=r.id and user_id=v_user;
  if v_last is not null and v_last>v_now-interval '4 seconds' then
    raise exception using errcode='P0001',message='Wait four seconds between reactions.';
  end if;
  -- Keep nonce history briefly for uncertain-network retries; no expired
  -- reaction is returned to clients, and idle rooms are cleaned by Cron.
  delete from numora_private.room_reactions where room_id=r.id and created_at<v_now-interval '1 minute';
  insert into numora_private.room_reactions(room_id,round_id,client_id,user_id,nickname,target_id,target_nickname,kind,created_at,expires_at)
    values(r.id,r.round_id,p_client_id,v_user,v_sender.nickname,p_target_id,v_target.nickname,p_kind,v_now,v_now+interval '6 seconds');
  return numora_private.room_reactions_snapshot(r.id,r.round_id,v_user);
end;
$$;

create or replace function public.numora_get_room_reactions(p_code text,p_room_id uuid,p_round_id uuid)
returns jsonb language sql security invoker set search_path='' as $$select numora_private.get_room_reactions(p_code,p_room_id,p_round_id);$$;
create or replace function public.numora_send_room_reaction(p_code text,p_room_id uuid,p_round_id uuid,p_client_id uuid,p_target_id uuid,p_kind text)
returns jsonb language sql security invoker set search_path='' as $$select numora_private.send_room_reaction(p_code,p_room_id,p_round_id,p_client_id,p_target_id,p_kind);$$;
revoke execute on function public.numora_get_room_reactions(text,uuid,uuid),numora_private.get_room_reactions(text,uuid,uuid),
  public.numora_send_room_reaction(text,uuid,uuid,uuid,uuid,text),numora_private.send_room_reaction(text,uuid,uuid,uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.numora_get_room_reactions(text,uuid,uuid),numora_private.get_room_reactions(text,uuid,uuid),
  public.numora_send_room_reaction(text,uuid,uuid,uuid,uuid,text),numora_private.send_room_reaction(text,uuid,uuid,uuid,uuid,text)
  to authenticated;

create or replace function numora_private.cleanup_room_reactions()
returns integer language plpgsql security definer set search_path='' as $$
declare v_deleted integer;
begin
  with expired as materialized(
    select id from numora_private.room_reactions where created_at<clock_timestamp()-interval '1 minute'
      order by created_at,id limit 1000 for update skip locked
  ), removed as(
    delete from numora_private.room_reactions m using expired e where m.id=e.id returning m.id
  ) select count(*)::integer into v_deleted from removed;
  return v_deleted;
end;
$$;
revoke execute on function numora_private.cleanup_room_reactions() from public,anon,authenticated,service_role;
do $$begin
  if exists(select 1 from pg_extension where extname='pg_cron') then
    execute 'select cron.schedule($1,$2,$3)'
      using 'numora-expire-reactions','*/5 * * * *','select numora_private.cleanup_room_reactions();';
  end if;
end;$$;
notify pgrst,'reload schema';
