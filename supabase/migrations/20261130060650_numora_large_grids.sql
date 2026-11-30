-- Add large grids without changing existing rooms, clocks or membership.
-- All board/progress arrays already use size²; widen only their bounded domains.
alter table public.numora_rooms drop constraint if exists numora_rooms_size_check;
alter table public.numora_rooms add constraint numora_rooms_size_check check (size between 5 and 10);
alter table public.numora_players drop constraint if exists numora_players_progress_count_check;
alter table public.numora_players add constraint numora_players_progress_count_check check (progress_count between 0 and 100);
alter table numora_private.room_round_results drop constraint if exists room_round_results_size_check;
alter table numora_private.room_round_results add constraint room_round_results_size_check check (size between 5 and 10);
alter table public.numora_players drop constraint if exists numora_player_grid_vote;
alter table public.numora_players add constraint numora_player_grid_vote check (
  (grid_vote_size is null and grid_vote_difficulty is null and grid_vote_phase is null and grid_vote_round_id is null)
  or (grid_vote_size is not null and grid_vote_difficulty is not null and grid_vote_phase is not null and grid_vote_round_id is not null
    and grid_vote_size between 5 and 10 and grid_vote_difficulty in ('Easy','Medium','Hard') and grid_vote_phase in ('lobby','finished'))
);

create or replace function numora_private.board_valid(p_puzzle jsonb, p_values integer[], p_complete boolean)
returns boolean language plpgsql immutable security invoker set search_path = '' as $$
declare
  n integer := (p_puzzle->>'size')::integer;
  v_givens integer[];
  v_direction integer; v_line integer; v_offset integer; v_start integer; v_at integer;
  v_run_length integer; v_number integer; v_seen integer[];
begin
  if n not between 5 and 10 or p_values is null or array_ndims(p_values) <> 1 or
    array_lower(p_values, 1) <> 1 or cardinality(p_values) <> n*n then return false; end if;
  v_givens := numora_private.int_array(p_puzzle->'givens', n*n, n, true);
  for v_at in 1..n*n loop
    if p_values[v_at] is null or p_values[v_at] < 0 or p_values[v_at] > n or
      (v_givens[v_at] <> 0 and v_givens[v_at] <> p_values[v_at]) then return false; end if;
  end loop;
  if not p_complete then return true; end if;
  for v_direction in 0..1 loop
    for v_line in 0..n-1 loop
      v_start := 0;
      for v_offset in 0..n-1 loop
        v_at := case when v_direction = 0 then v_line*n+v_offset else v_offset*n+v_line end;
        if v_offset = n-1 or (case when v_direction = 0 then p_puzzle->'rightWalls' else p_puzzle->'bottomWalls' end ->> v_at)::boolean then
          v_run_length := v_offset-v_start+1;
          v_seen := array[]::integer[];
          for v_number in v_start..v_offset loop
            v_at := case when v_direction = 0 then v_line*n+v_number else v_number*n+v_line end;
            if p_values[v_at+1] < 1 or p_values[v_at+1] > v_run_length or p_values[v_at+1] = any(v_seen) then return false; end if;
            v_seen := array_append(v_seen, p_values[v_at+1]);
          end loop;
          v_start := v_offset+1;
        end if;
      end loop;
    end loop;
  end loop;
  return true;
exception when others then return false;
end;
$$;

create or replace function numora_private.puzzle_valid(p_puzzle jsonb)
returns boolean language plpgsql immutable security invoker set search_path = '' as $$
declare n integer; v_wall jsonb; v_solution integer[];
begin
  if p_puzzle is null or jsonb_typeof(p_puzzle) <> 'object' or jsonb_typeof(p_puzzle->'size') is distinct from 'number' then return false; end if;
  n := (p_puzzle->>'size')::integer;
  if n not between 5 and 10 or (p_puzzle->>'size')::numeric <> n or
    jsonb_typeof(p_puzzle->'difficulty') is distinct from 'string' or p_puzzle->>'difficulty' not in ('Easy','Medium','Hard') or
    jsonb_typeof(p_puzzle->'title') is distinct from 'string' or char_length(p_puzzle->>'title') not between 1 and 80 or
    jsonb_typeof(p_puzzle->'description') is distinct from 'string' or char_length(p_puzzle->>'description') > 300 then return false; end if;
  if jsonb_typeof(p_puzzle->'rightWalls') is distinct from 'array' or jsonb_array_length(p_puzzle->'rightWalls') <> n*n or
    jsonb_typeof(p_puzzle->'bottomWalls') is distinct from 'array' or jsonb_array_length(p_puzzle->'bottomWalls') <> n*n then return false; end if;
  for v_wall in select value from jsonb_array_elements(p_puzzle->'rightWalls') union all select value from jsonb_array_elements(p_puzzle->'bottomWalls') loop
    if jsonb_typeof(v_wall) <> 'boolean' then return false; end if;
  end loop;
  v_solution := numora_private.int_array(p_puzzle->'solution', n*n, n, false);
  return numora_private.board_valid(p_puzzle, v_solution, true);
exception when others then return false;
end;
$$;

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
  perform numora_private.rate_limit(v_user,'grid_vote',60,60);
  update public.numora_players set grid_vote_size=p_size,grid_vote_difficulty=p_difficulty,
    grid_vote_phase=case when p_size is null then null else p_phase end,
    grid_vote_round_id=case when p_size is null then null else r.round_id end,last_seen_at=clock_timestamp()
    where room_id=r.id and user_id=v_user;
  -- A vote cannot change the selected board, readiness, or any player's progress.
  return numora_private.get_room(r.code);
end;
$$;

notify pgrst,'reload schema';
