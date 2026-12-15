begin;

alter table game.rooms
  add column if not exists config jsonb not null default '{"preset":"balanced","vampires":null,"roles":["seer","guard","hunter","scout","trickster"],"revealOnDeath":true,"earlyVote":true}'::jsonb,
  add column if not exists empty_since timestamptz,
  add column if not exists last_active_at timestamptz not null default clock_timestamp();

alter table game.players
  add column if not exists last_seen timestamptz not null default clock_timestamp(),
  add column if not exists hunter_mark uuid,
  add column if not exists healer_used boolean not null default false,
  add column if not exists target_mode text not null default 'normal',
  add column if not exists skip_vote boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'players_target_mode_check' and conrelid = 'game.players'::regclass
  ) then
    alter table game.players
      add constraint players_target_mode_check check (target_mode in ('normal', 'poison'));
  end if;
end;
$$;

create or replace function game.role_title(role_key text) returns text
language sql immutable set search_path = '' as $$
  select case role_key
    when 'villager' then 'Köylü'
    when 'seer' then 'Kâhin'
    when 'guard' then 'Bekçi'
    when 'hunter' then 'Avcı'
    when 'scout' then 'İzci'
    when 'healer' then 'Şifacı'
    when 'vampire' then 'Vampir'
    when 'trickster' then 'Hilekâr Vampir'
    when 'jester' then 'Soytarı'
    else coalesce(role_key, '')
  end;
$$;

create or replace function game.recap(room_code text, line text) returns void
language sql set search_path = '' as $$
  insert into game.feed(room, channel, body) values (room_code, 'recap', line);
$$;

create or replace function game.room_expired(r game.rooms) returns boolean
language sql stable set search_path = '' as $$
  select (r.empty_since is not null and r.empty_since < clock_timestamp() - interval '15 minutes')
    or (r.last_active_at < clock_timestamp() - interval '30 minutes');
$$;

create or replace function game.normalize_config(raw jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  src jsonb := case when raw is not null and jsonb_typeof(raw) = 'object' then raw else '{}'::jsonb end;
  preset_val text;
  vamp_val int;
  roles_val jsonb;
  reveal_val boolean;
  early_val boolean;
begin
  preset_val := case when src->>'preset' in ('classic', 'balanced', 'chaos', 'custom')
    then src->>'preset' else 'balanced' end;
  if jsonb_typeof(src->'vampires') = 'number' and (src->>'vampires') ~ '^[1-3]$' then
    vamp_val := (src->>'vampires')::int;
  else
    vamp_val := null;
  end if;
  if jsonb_typeof(src->'roles') = 'array' then
    select coalesce(jsonb_agg(r order by ord), '[]'::jsonb) into roles_val
    from unnest(array['seer','guard','hunter','scout','jester','trickster','healer']) with ordinality as allowed(r, ord)
    where exists (
      select 1 from jsonb_array_elements_text(src->'roles') as elem where elem = allowed.r
    );
  else
    roles_val := '["seer","guard","hunter","scout","trickster"]'::jsonb;
  end if;
  reveal_val := case when jsonb_typeof(src->'revealOnDeath') = 'boolean'
    then (src->>'revealOnDeath')::boolean else true end;
  early_val := case when jsonb_typeof(src->'earlyVote') = 'boolean'
    then (src->>'earlyVote')::boolean else true end;
  return jsonb_build_object(
    'preset', preset_val,
    'vampires', vamp_val,
    'roles', roles_val,
    'revealOnDeath', reveal_val,
    'earlyVote', early_val
  );
end;
$$;

create or replace function game.touch(room_code text) returns void
language sql set search_path = '' as $$
  update game.rooms set touched_at = clock_timestamp(), last_active_at = clock_timestamp() where code = room_code;
  update public.kg_signal set rev = rev + 1 where code = room_code;
$$;

create or replace function game.finish_check(room_code text, can_draw boolean) returns boolean
language plpgsql set search_path = '' as $$
declare vampires int; others int; victor text;
begin
  select
    count(*) filter (where role in ('vampire', 'trickster')),
    count(*) filter (where role not in ('vampire', 'trickster'))
    into vampires, others
  from game.players where room = room_code and alive;

  victor := case
    when vampires = 0 then 'village'
    when vampires >= others then 'vampire'
    when can_draw then 'draw'
  end;
  if victor is null then return false; end if;

  update game.rooms set phase = 'finished', stage = stage + 1, deadline = null, winner = victor where code = room_code;
  perform game.log(room_code, case victor
    when 'village' then 'Köylüler kazandı.'
    when 'vampire' then 'Vampirler kazandı.'
    else 'Kasaba meclisi dağıldı. Oyun berabere.'
  end);
  return true;
end;
$$;

create or replace function game.winning_target(room_code text, vampires_only boolean) returns uuid
language sql set search_path = '' as $$
  with ranked as (
    select target, rank() over (order by count(*) desc) as place
    from game.players
    where room = room_code and alive and target is not null
      and (not vampires_only or role in ('vampire', 'trickster'))
    group by target
  )
  select case when count(*) = 1 then (array_agg(target))[1] end from ranked where place = 1;
$$;

create or replace function game.trigger_hunter(room_code text, hunter_uid uuid, reveal_on_death boolean) returns void
language plpgsql set search_path = '' as $$
declare
  h game.players;
  m_name text;
  m_role text;
begin
  select * into h from game.players where room = room_code and uid = hunter_uid;
  if not found or h.hunter_mark is null then return; end if;
  update game.players set alive = false
    where room = room_code and uid = h.hunter_mark and alive
    returning name, role into m_name, m_role;
  if not found then return; end if;
  perform game.log(room_code,
    'Avcı ' || h.name || ' son nefesinde ' || m_name || ' oyuncusunu da yanında götürdü'
    || case when reveal_on_death then ' (' || game.role_title(m_role) || ').' else '.' end);
  perform game.recap(room_code,
    format('Avcı (%s) son nefesinde %s (%s) oyuncusunu vurdu.', h.name, m_name, game.role_title(m_role)));
end;
$$;

create or replace function game.advance(room_code text) returns void
language plpgsql set search_path = '' as $$
declare
  r game.rooms;
  reveal_on_death boolean;
  vamp_victim uuid;
  poison_victim uuid;
  v_uid uuid;
  v_name text;
  v_role text;
  dead_count int;
  dead_hunter uuid;
  vote_count int;
  actor_rec record;
  moved boolean;
  seen_label text;
begin
  select * into r from game.rooms where code = room_code;
  if r.deadline is null or r.deadline > clock_timestamp() then return; end if;
  reveal_on_death := coalesce((r.config->>'revealOnDeath')::boolean, true);

  if r.phase = 'night' then
    -- 1. Save Hunter's latest night mark before resolving deaths
    update game.players set hunter_mark = target
      where room = room_code and alive and role = 'hunter' and target is not null;

    -- 2. Scout inspection (detects real role moves, ignores harmless villager/jester decoys)
    for actor_rec in
      select s.uid as scout_uid, s.name as scout_name, t.name as subj_name, t.role as subj_role,
             t.target as subj_target, t.target_mode as subj_mode, t.healer_used as subj_healer_used
      from game.players s
      join game.players t on t.room = room_code and t.uid = s.target
      where s.room = room_code and s.alive and s.role = 'scout' and s.target is not null
    loop
      moved := (actor_rec.subj_target is not null) and (
        actor_rec.subj_role in ('vampire', 'trickster', 'seer', 'guard', 'hunter', 'scout')
        or (actor_rec.subj_role = 'healer' and actor_rec.subj_mode = 'poison' and not actor_rec.subj_healer_used)
      );
      seen_label := case when moved then 'Gece hareketliydi' else 'Gece evinde kaldı' end;
      update game.players set vision = format('%s. gece · %s: %s', r.round, actor_rec.subj_name, seen_label)
        where room = room_code and uid = actor_rec.scout_uid;
      perform game.recap(room_code,
        format('%s. gece · İzci (%s) → %s (%s).', r.round, actor_rec.scout_name, actor_rec.subj_name, seen_label));
    end loop;

    -- 3. Seer inspection (Trickster appears as village side)
    for actor_rec in
      select s.uid as seer_uid, s.name as seer_name, t.name as subj_name, t.role as subj_role
      from game.players s
      join game.players t on t.room = room_code and t.uid = s.target
      where s.room = room_code and s.alive and s.role = 'seer' and s.target is not null
    loop
      seen_label := case when actor_rec.subj_role = 'vampire' then 'Vampir' else 'Köy tarafında' end;
      update game.players set vision = format('%s. gece · %s: %s', r.round, actor_rec.subj_name, seen_label)
        where room = room_code and uid = actor_rec.seer_uid;
      perform game.recap(room_code,
        format('%s. gece · Kâhin (%s) → %s (%s).', r.round, actor_rec.seer_name, actor_rec.subj_name, seen_label));
    end loop;

    -- 4. Guard & Vampire attack
    vamp_victim := game.winning_target(room_code, true);
    if vamp_victim is not null then
      select name into v_name from game.players where room = room_code and uid = vamp_victim;
      if exists (select 1 from game.players where room = room_code and alive and role = 'guard' and target = vamp_victim) then
        perform game.recap(room_code, format('%s. gece · Vampirler %s oyuncusunu hedefledi, Bekçi kurtardı.', r.round, v_name));
        vamp_victim := null;
      else
        perform game.recap(room_code, format('%s. gece · Vampirler %s oyuncusunu hedefledi.', r.round, v_name));
      end if;
    end if;
    update game.players set last_guard = target where room = room_code and alive and role = 'guard';

    -- 5. Healer 1-time poison
    poison_victim := null;
    for actor_rec in
      select h.uid as healer_uid, h.name as healer_name, t.uid as subj_uid, t.name as subj_name
      from game.players h
      join game.players t on t.room = room_code and t.uid = h.target and t.alive
      where h.room = room_code and h.alive and h.role = 'healer'
        and not h.healer_used and h.target_mode = 'poison' and h.target is not null
      limit 1
    loop
      poison_victim := actor_rec.subj_uid;
      update game.players set healer_used = true where room = room_code and uid = actor_rec.healer_uid;
      perform game.recap(room_code,
        format('%s. gece · Şifacı (%s) zehrini %s üzerinde kullandı.', r.round, actor_rec.healer_name, actor_rec.subj_name));
    end loop;

    -- 6. Apply night deaths
    dead_count := 0;
    dead_hunter := null;
    for v_uid in
      select distinct u from unnest(array[vamp_victim, poison_victim]) as u where u is not null
    loop
      update game.players set alive = false
        where room = room_code and uid = v_uid and alive
        returning name, role into v_name, v_role;
      if found then
        dead_count := dead_count + 1;
        if v_role = 'hunter' then dead_hunter := v_uid; end if;
        perform game.log(room_code, v_name || ' geceyi atlatamadı'
          || case when reveal_on_death then ' (' || game.role_title(v_role) || ').' else '.' end);
      end if;
    end loop;

    if dead_count = 0 then
      perform game.log(room_code, 'Şafak söktü. Geceyi herkes atlattı.');
    end if;

    -- 7. Hunter retaliation if killed at night
    if dead_hunter is not null then
      perform game.trigger_hunter(room_code, dead_hunter, reveal_on_death);
    end if;

    if not game.finish_check(room_code, false) then
      update game.rooms set phase = 'day', stage = stage + 1,
        deadline = clock_timestamp() + make_interval(secs => pace)
        where code = room_code;
    end if;

  elsif r.phase = 'day' then
    update game.rooms set phase = 'vote', stage = stage + 1,
      deadline = clock_timestamp() + make_interval(secs => greatest(20, pace / 2))
      where code = room_code;
    perform game.log(room_code, 'Meydan oylaması başladı.');

  elsif r.phase = 'vote' then
    vamp_victim := game.winning_target(room_code, false);
    if vamp_victim is null then
      perform game.log(room_code, 'Oylamadan eleme kararı çıkmadı.');
      perform game.recap(room_code, format('%s. tur oylaması · Eşitlik veya boş oy, kimse elenmedi.', r.round));
    else
      select count(*) into vote_count from game.players where room = room_code and alive and target = vamp_victim;
      update game.players set alive = false where room = room_code and uid = vamp_victim
        returning name, role into v_name, v_role;
      perform game.log(room_code, v_name || ' kasabadan sürüldü'
        || case when reveal_on_death then ' (' || game.role_title(v_role) || ').' else '.' end);
      perform game.recap(room_code,
        format('%s. tur oylaması · %s (%s, %s oy) kasabadan sürüldü.', r.round, v_name, game.role_title(v_role), vote_count));

      if v_role = 'jester' then
        update game.rooms set phase = 'finished', stage = stage + 1, deadline = null, winner = 'jester'
          where code = room_code;
        perform game.log(room_code, 'Soytarı ' || v_name || ' kendini astırdı ve oyunu tek başına kazandı!');
        update game.players set target = null, target_mode = 'normal', skip_vote = false where room = room_code;
        perform game.touch(room_code);
        return;
      end if;

      if v_role = 'hunter' then
        perform game.trigger_hunter(room_code, vamp_victim, reveal_on_death);
      end if;
    end if;

    if not game.finish_check(room_code, r.round >= 12) then
      update game.rooms set phase = 'night', round = round + 1, stage = stage + 1,
        deadline = clock_timestamp() + make_interval(secs => greatest(25, pace * 2 / 3))
        where code = room_code;
      perform game.log(room_code, format('%s. gece başladı.', r.round + 1));
    end if;
  end if;

  update game.players set target = null, target_mode = 'normal', skip_vote = false where room = room_code;
  perform game.touch(room_code);
end;
$$;

create or replace function game.snapshot(room_code text, actor uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  r game.rooms;
  me game.players;
  reveal_on_death boolean;
  alive_total int;
  skip_total int;
begin
  select * into r from game.rooms where code = room_code;
  select * into me from game.players where room = room_code and uid = actor;
  reveal_on_death := coalesce((r.config->>'revealOnDeath')::boolean, true);
  select
    count(*) filter (where alive),
    count(*) filter (where alive and skip_vote)
    into alive_total, skip_total
  from game.players where room = room_code;

  return jsonb_build_object(
    'room', jsonb_build_object(
      'code', r.code, 'host', r.host, 'phase', r.phase, 'round', r.round,
      'stage', r.stage, 'pace', r.pace, 'deadline', r.deadline, 'winner', r.winner,
      'now', clock_timestamp(), 'config', game.normalize_config(r.config),
      'skipCount', skip_total, 'skipNeeded', (alive_total / 2) + 1
    ),
    'me', jsonb_build_object(
      'id', me.uid, 'role', me.role, 'target', me.target, 'targetMode', me.target_mode,
      'vision', me.vision, 'lastGuard', me.last_guard, 'hunterMark', me.hunter_mark,
      'healerUsed', me.healer_used, 'skipVote', me.skip_vote
    ),
    'people', (select jsonb_agg(jsonb_build_object(
      'id', uid, 'name', name, 'ready', ready, 'alive', alive,
      'online', (last_seen > clock_timestamp() - interval '75 seconds'),
      'role', case
        when r.phase = 'finished' or uid = actor
          or (not alive and reveal_on_death)
          or (me.role in ('vampire', 'trickster') and role in ('vampire', 'trickster'))
        then role end
    ) order by seat) from game.players where room = room_code),
    'feed', (select coalesce(jsonb_agg(to_jsonb(lines) order by id), '[]'::jsonb) from (
      select id, channel, body from game.feed
      where room = room_code and channel = 'log'
      order by id desc limit 40
    ) lines),
    'recap', case when r.phase = 'finished' then (
      select coalesce(jsonb_agg(to_jsonb(recaps) order by id), '[]'::jsonb) from (
        select id, body from game.feed
        where room = room_code and channel = 'recap'
        order by id asc limit 120
      ) recaps
    ) else '[]'::jsonb end
  );
end;
$$;

create or replace function public.kg_play(
  action text, room_code text default '', value text default '', expected_stage int default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  chosen_code text := upper(btrim(room_code));
  input text := btrim(value);
  r game.rooms;
  me game.players;
  subject game.players;
  cfg jsonb;
  n int;
  max_v int;
  desired_v int;
  vampires int;
  use_trickster boolean;
  role_pool text[];
  max_specials int;
  special_count int;
  spec_role text;
  min_p int;
  i int;
  inserted text;
  target_mode_val text;
  target_uid_text text;
  alive_total int;
  skip_total int;
begin
  if actor is null then raise exception 'Oturum açman gerekiyor.'; end if;

  if action = 'create' then
    if input is null or char_length(input) not between 2 and 20 or input ~ '[[:cntrl:]]' then
      raise exception 'Takma adın 2–20 karakter olmalı.';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(actor::text, 15));
    if (select count(*) from game.rooms where host = actor and created_at > now() - interval '1 hour') >= 5 then
      raise exception 'Bir saat içinde en fazla beş oda açabilirsin.';
    end if;
    -- Clean up expired rooms (empty > 15 min or inactive > 30 min)
    delete from game.rooms
      where game.rooms.code in (
        select expired.code from game.rooms expired
        where (expired.empty_since is not null and expired.empty_since < clock_timestamp() - interval '15 minutes')
          or expired.last_active_at < clock_timestamp() - interval '30 minutes'
        limit 50 for update skip locked
      );
    loop
      select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '')
        into chosen_code from generate_series(1, 6);
      insert into game.rooms(code, host) values (chosen_code, actor)
        on conflict do nothing returning game.rooms.code into inserted;
      exit when inserted is not null;
    end loop;
    insert into game.players(room, uid, name, ready) values (chosen_code, actor, input, true);
    insert into public.kg_signal(code) values (chosen_code);
    return game.snapshot(chosen_code, actor);
  end if;

  if chosen_code is null or chosen_code !~ '^[A-HJ-NP-Z2-9]{6}$' then
    raise exception 'Altı karakterli bir oda kodu gir.';
  end if;
  select * into r from game.rooms where game.rooms.code = chosen_code for update;
  if not found then raise exception 'Bu kodla eşleşen bir oda bulunamadı.'; end if;
  if game.room_expired(r) then
    delete from game.rooms where game.rooms.code = chosen_code;
    raise exception 'Bu oda uzun süre kullanılmadığı için kapandı.';
  end if;

  select * into me from game.players where room = chosen_code and uid = actor;
  if not found then
    if action <> 'join' then raise exception 'Bu odaya önce katılmalısın.'; end if;
    if r.phase <> 'lobby' then raise exception 'Bu oyun çoktan başladı.'; end if;
    if input is null or char_length(input) not between 2 and 20 or input ~ '[[:cntrl:]]' then
      raise exception 'Takma adın 2–20 karakter olmalı.';
    end if;
    select count(*) into n from game.players where room = chosen_code;
    if n >= 12 then raise exception 'Oda dolu.'; end if;
    if exists(select 1 from game.players where room = chosen_code and lower(name) = lower(input)) then
      raise exception 'Bu takma ad odada kullanılıyor.';
    end if;
    if n = 0 then
      -- Reclaiming an empty room within its 15-minute grace window
      update game.rooms set host = actor, empty_since = null, phase = 'lobby', round = 0, winner = null, deadline = null
        where game.rooms.code = chosen_code;
      insert into game.players(room, uid, name, ready) values (chosen_code, actor, input, true);
    else
      insert into game.players(room, uid, name) values (chosen_code, actor, input);
    end if;
    perform game.touch(chosen_code);
    return game.snapshot(chosen_code, actor);
  end if;

  if me.last_seen < clock_timestamp() - interval '15 seconds' or action <> 'sync' then
    update game.players set last_seen = clock_timestamp() where room = chosen_code and uid = actor;
  end if;
  if r.last_active_at < clock_timestamp() - interval '45 seconds' then
    update game.rooms set last_active_at = clock_timestamp() where game.rooms.code = chosen_code;
  end if;

  perform game.advance(chosen_code);
  select * into r from game.rooms where game.rooms.code = chosen_code;
  select * into me from game.players where room = chosen_code and uid = actor;

  if action in ('join', 'sync') then return game.snapshot(chosen_code, actor); end if;

  -- A delayed command returns the refreshed state and cannot affect a later phase.
  if expected_stage is distinct from r.stage then
    return game.snapshot(chosen_code, actor) || jsonb_build_object('notice', 'Aşama değişti. Durumu güncelledik.');
  end if;

  case action
    when 'ready' then
      if r.phase <> 'lobby' then raise exception 'Oyun başladı.'; end if;
      update game.players set ready = not ready where room = chosen_code and uid = actor and uid <> r.host;

    when 'pace' then
      if r.phase <> 'lobby' or r.host <> actor or input is null or input not in ('45', '75', '120') then
        raise exception 'Süreyi bekleme odasında sadece kurucu değiştirebilir.';
      end if;
      update game.rooms set pace = input::int where game.rooms.code = chosen_code;

    when 'config' then
      if r.phase <> 'lobby' or r.host <> actor then
        raise exception 'Oda ayarlarını bekleme odasında sadece kurucu değiştirebilir.';
      end if;
      begin
        cfg := game.normalize_config(input::jsonb);
      exception when invalid_text_representation then
        raise exception 'Geçersiz oda ayarı.';
      end;
      update game.rooms set config = cfg where game.rooms.code = chosen_code;

    when 'kick' then
      if r.phase <> 'lobby' or r.host <> actor then
        raise exception 'Bekleme odasında yalnızca kurucu oyuncu çıkarabilir.';
      end if;
      if coalesce(input, '') = '' or input = actor::text then
        raise exception 'Bu oyuncuyu çıkaramazsın.';
      end if;
      delete from game.players where room = chosen_code and uid::text = input;

    when 'leave' then
      if r.phase not in ('lobby', 'finished') then return '{}'::jsonb; end if;
      delete from game.players where room = chosen_code and uid = actor;
      if not exists(select 1 from game.players where room = chosen_code) then
        -- Keep empty room open for 15 minutes so disconnected players can return with the same code
        delete from game.feed where room = chosen_code;
        update game.rooms
          set empty_since = clock_timestamp(), phase = 'lobby', round = 0, winner = null,
              deadline = null, stage = stage + 1, last_active_at = clock_timestamp()
          where game.rooms.code = chosen_code;
      else
        if r.host = actor then
          update game.rooms set host = (select uid from game.players where room = chosen_code order by seat limit 1)
            where game.rooms.code = chosen_code;
          update game.players set ready = true
            where room = chosen_code and uid = (select host from game.rooms where game.rooms.code = chosen_code);
        end if;
        perform game.touch(chosen_code);
      end if;
      return '{}'::jsonb;

    when 'start' then
      if r.phase <> 'lobby' or r.host <> actor then raise exception 'Oyunu sadece oda kurucusu başlatabilir.'; end if;
      select count(*) into n from game.players where room = chosen_code;
      if n < 4 or exists(select 1 from game.players where room = chosen_code and not ready) then
        raise exception 'Başlamak için en az 4 oyuncu olmalı ve herkes hazır olmalı.';
      end if;

      cfg := game.normalize_config(r.config);
      max_v := greatest(1, least(3, (n - 1) / 2));
      desired_v := coalesce((cfg->>'vampires')::int, case when n >= 11 then 3 when n >= 7 then 2 else 1 end);
      vampires := greatest(1, least(max_v, desired_v));
      role_pool := array[]::text[];
      use_trickster := exists(select 1 from jsonb_array_elements_text(cfg->'roles') x where x = 'trickster')
        and n >= 8 and vampires >= 2;

      if use_trickster then
        role_pool := array_append(role_pool, 'trickster');
        for i in 2..vampires loop role_pool := array_append(role_pool, 'vampire'); end loop;
      else
        for i in 1..vampires loop role_pool := array_append(role_pool, 'vampire'); end loop;
      end if;

      max_specials := greatest(0, (n - vampires) - 1);
      special_count := 0;
      foreach spec_role in array array['seer', 'guard', 'hunter', 'scout', 'jester', 'healer'] loop
        exit when special_count >= max_specials;
        min_p := case spec_role
          when 'seer' then 4 when 'guard' then 5 when 'hunter' then 6
          when 'scout' then 7 when 'jester' then 7 when 'healer' then 9
        end;
        if exists(select 1 from jsonb_array_elements_text(cfg->'roles') x where x = spec_role) and n >= min_p then
          role_pool := array_append(role_pool, spec_role);
          special_count := special_count + 1;
        end if;
      end loop;

      while coalesce(array_length(role_pool, 1), 0) < n loop
        role_pool := array_append(role_pool, 'villager');
      end loop;

      delete from game.feed where room = chosen_code;
      with shuffled as (
        select uid, row_number() over (order by random()) as position
        from game.players where room = chosen_code
      )
      update game.players p
        set role = role_pool[shuffled.position],
            target = null, target_mode = 'normal', vision = null, last_guard = null,
            hunter_mark = null, healer_used = false, skip_vote = false, alive = true
        from shuffled where p.room = chosen_code and p.uid = shuffled.uid;

      update game.rooms set phase = 'night', stage = stage + 1, round = 1, winner = null,
        deadline = clock_timestamp() + make_interval(secs => greatest(25, pace * 2 / 3))
        where game.rooms.code = chosen_code;
      perform game.log(chosen_code, 'İlk gece başladı. Roller dağıtıldı.');

    when 'reset' then
      if r.phase <> 'finished' or r.host <> actor then raise exception 'Yeni turu oda kurucusu açabilir.'; end if;
      delete from game.feed where room = chosen_code;
      update game.players
        set role = null, target = null, target_mode = 'normal', vision = null, last_guard = null,
            hunter_mark = null, healer_used = false, skip_vote = false, alive = true, ready = (uid = actor)
        where room = chosen_code;
      update game.rooms set phase = 'lobby', round = 0, stage = stage + 1, winner = null, deadline = null
        where game.rooms.code = chosen_code;

    when 'target' then
      if not me.alive or r.phase not in ('night', 'vote') then
        raise exception 'Bu aşamada hedef seçemezsin.';
      end if;
      if coalesce(input, '') = '' then
        update game.players set target = null, target_mode = 'normal' where room = chosen_code and uid = actor;
      else
        if left(input, 7) = 'poison:' then
          if r.phase <> 'night' or me.role <> 'healer' or me.healer_used then
            raise exception 'Zehir hakkını şu an kullanamazsın.';
          end if;
          target_mode_val := 'poison';
          target_uid_text := substr(input, 8);
        else
          target_mode_val := 'normal';
          target_uid_text := input;
        end if;
        select * into subject from game.players where room = chosen_code and uid::text = target_uid_text and alive;
        if not found
          or (subject.uid = actor and (r.phase = 'vote' or me.role <> 'guard'))
          or (r.phase = 'night' and me.role in ('vampire', 'trickster') and subject.role in ('vampire', 'trickster'))
          or (r.phase = 'night' and me.role = 'guard' and subject.uid = me.last_guard) then
          raise exception 'Bu oyuncuyu seçemezsin.';
        end if;
        update game.players set target = subject.uid, target_mode = target_mode_val
          where room = chosen_code and uid = actor;
      end if;

    when 'skip_day' then
      if not me.alive or r.phase <> 'day' or not coalesce((r.config->>'earlyVote')::boolean, true) then
        raise exception 'Şu an oylamaya erken geçilemez.';
      end if;
      update game.players set skip_vote = not skip_vote where room = chosen_code and uid = actor;
      select count(*) filter (where alive), count(*) filter (where alive and skip_vote)
        into alive_total, skip_total
      from game.players where room = chosen_code;
      if skip_total >= (alive_total / 2) + 1 then
        update game.rooms set deadline = clock_timestamp() where game.rooms.code = chosen_code;
        perform game.advance(chosen_code);
        return game.snapshot(chosen_code, actor);
      end if;

    when 'force_vote' then
      if r.phase <> 'day' or r.host <> actor or not coalesce((r.config->>'earlyVote')::boolean, true) then
        raise exception 'Tartışmayı yalnızca oda kurucusu bitirebilir.';
      end if;
      update game.rooms set deadline = clock_timestamp() where game.rooms.code = chosen_code;
      perform game.advance(chosen_code);
      return game.snapshot(chosen_code, actor);

    else
      raise exception 'Bu işlem kullanılamıyor.';
  end case;

  perform game.touch(chosen_code);
  return game.snapshot(chosen_code, actor);
end;
$$;

commit;
