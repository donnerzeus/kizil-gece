begin;

create schema game;
revoke all on schema game from public;

create table game.rooms (
  code text primary key,
  host uuid not null,
  phase text not null default 'lobby',
  round int not null default 0,
  stage int not null default 0,
  pace int not null default 75 check (pace in (45,75,120)),
  deadline timestamptz,
  winner text,
  created_at timestamptz not null default now(),
  touched_at timestamptz not null default now()
);

create table game.players (
  room text references game.rooms(code) on delete cascade,
  uid uuid not null,
  name text not null,
  seat int generated always as identity,
  ready boolean not null default false,
  alive boolean not null default true,
  role text,
  target uuid,
  last_guard uuid,
  vision text,
  primary key (room, uid)
);
create unique index player_names on game.players(room, lower(name));

create table game.feed (
  id bigint generated always as identity primary key,
  room text not null references game.rooms(code) on delete cascade,
  channel text not null,
  author text,
  uid uuid,
  body text not null,
  sent_at timestamptz not null default clock_timestamp()
);
create index feed_room_channel on game.feed(room, channel, id desc);
create index feed_throttle on game.feed(room, uid, id desc);

-- Realtime publishes a change notification without roles, votes or messages.
create table public.kg_signal (
  code text primary key references game.rooms(code) on delete cascade,
  rev bigint not null default 0
);
alter table public.kg_signal enable row level security;
revoke all on public.kg_signal from public, anon, authenticated;
grant select on public.kg_signal to authenticated;
alter publication supabase_realtime add table public.kg_signal;

create function game.member(room_code text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from game.players where room=room_code and uid=auth.uid());
$$;
revoke all on function game.member(text) from public;
grant execute on function game.member(text) to authenticated;
create policy kg_signal_member on public.kg_signal for select to authenticated
  using (game.member(code));

create function game.log(room_code text, line text) returns void
language sql set search_path = '' as $$
  insert into game.feed(room,channel,body) values (room_code,'log',line);
$$;

create function game.touch(room_code text) returns void
language sql set search_path = '' as $$
  update game.rooms set touched_at=clock_timestamp() where code=room_code;
  update public.kg_signal set rev=rev+1 where code=room_code;
$$;

create function game.finish_check(room_code text, can_draw boolean) returns boolean
language plpgsql set search_path = '' as $$
declare vampires int; villagers int; victor text;
begin
  select count(*) filter (where role='vampire'), count(*) filter (where role<>'vampire')
    into vampires,villagers from game.players where room=room_code and alive;
  victor := case when vampires=0 then 'village' when vampires>=villagers then 'vampire'
    when can_draw then 'draw' end;
  if victor is null then return false; end if;
  update game.rooms set phase='finished', stage=stage+1, deadline=null, winner=victor where code=room_code;
  perform game.log(room_code, case victor when 'village' then 'Köylüler kazandı.'
    when 'vampire' then 'Vampirler kazandı.' else 'Kasaba meclisi dağıldı. Oyun berabere.' end);
  return true;
end;
$$;

-- A unique plurality wins. A tie or an empty ballot spares everyone.
create function game.winning_target(room_code text, vampires_only boolean) returns uuid
language sql set search_path = '' as $$
  with ranked as (
    select target, rank() over (order by count(*) desc) as place
    from game.players
    where room=room_code and alive and target is not null and (not vampires_only or role='vampire')
    group by target
  )
  select case when count(*)=1 then (array_agg(target))[1] end from ranked where place=1;
$$;

create function game.advance(room_code text) returns void
language plpgsql set search_path = '' as $$
declare r game.rooms; victim uuid; victim_name text; victim_role text;
begin
  select * into r from game.rooms where code=room_code;
  if r.deadline is null or r.deadline>clock_timestamp() then return; end if;

  if r.phase='night' then
    victim := game.winning_target(room_code,true);
    update game.players seer
      set vision=format('%s. gece · %s: %s',r.round,subject.name,
        case when subject.role='vampire' then 'Vampir' else 'Köy tarafında' end)
      from game.players subject
      where seer.room=room_code and seer.alive and seer.role='seer'
        and subject.room=room_code and subject.uid=seer.target;
    update game.players set last_guard=target where room=room_code and alive and role='guard';
    if victim is not null and not exists(
      select 1 from game.players where room=room_code and alive and role='guard' and target=victim
    ) then
      update game.players set alive=false where room=room_code and uid=victim returning name,role into victim_name,victim_role;
      perform game.log(room_code, victim_name || ' geceyi atlatamadı.');
    else
      perform game.log(room_code, 'Şafak söktü. Geceyi herkes atlattı.');
    end if;
    if not game.finish_check(room_code,false) then
      update game.rooms set phase='day',stage=stage+1,deadline=clock_timestamp()+make_interval(secs=>pace)
        where code=room_code;
    end if;
  elsif r.phase='day' then
    update game.rooms set phase='vote',stage=stage+1,
      deadline=clock_timestamp()+make_interval(secs=>greatest(20,pace/2)) where code=room_code;
    perform game.log(room_code,'Meydan oylaması başladı.');
  elsif r.phase='vote' then
    victim := game.winning_target(room_code,false);
    if victim is null then
      perform game.log(room_code,'Oylamadan eleme kararı çıkmadı.');
    else
      update game.players set alive=false where room=room_code and uid=victim returning name,role into victim_name,victim_role;
      perform game.log(room_code, victim_name || ' kasabadan sürüldü.');
    end if;
    if not game.finish_check(room_code,r.round>=12) then
      update game.rooms set phase='night',round=round+1,stage=stage+1,
        deadline=clock_timestamp()+make_interval(secs=>greatest(25,pace*2/3)) where code=room_code;
      perform game.log(room_code,format('%s. gece başladı.',r.round+1));
    end if;
  end if;
  update game.players set target=null where room=room_code;
  perform game.touch(room_code);
end;
$$;

create function game.snapshot(room_code text, actor uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare r game.rooms; me game.players; private_channel text;
begin
  select * into r from game.rooms where code=room_code;
  select * into me from game.players where room=room_code and uid=actor;
  private_channel := case when not me.alive then 'ghost' when me.role='vampire' then 'vampire' end;
  return jsonb_build_object(
    'room', jsonb_build_object('code',r.code,'host',r.host,'phase',r.phase,'round',r.round,
      'stage',r.stage,'pace',r.pace,'deadline',r.deadline,'winner',r.winner,'now',clock_timestamp()),
    'me', jsonb_build_object('id',me.uid,'role',me.role,'target',me.target,
      'vision',me.vision,'lastGuard',me.last_guard),
    'people', (select jsonb_agg(jsonb_build_object(
      'id',uid,'name',name,'ready',ready,'alive',alive,
      'role',case when r.phase='finished' or uid=actor or (me.role='vampire' and role='vampire') then role end
    ) order by seat) from game.players where room=room_code),
    'feed', (select coalesce(jsonb_agg(to_jsonb(lines) order by id),'[]'::jsonb) from (
      select id, channel, author, body from game.feed
      where room=room_code and channel in ('log','public',private_channel)
      order by id desc limit 180
    ) lines)
  );
end;
$$;

create function public.kg_play(
  action text, room_code text default '', value text default '', expected_stage int default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  chosen_code text := upper(btrim(room_code));
  input text := btrim(value);
  r game.rooms;
  me game.players;
  subject game.players;
  n int; vampires int; channel_name text; inserted text;
begin
  if actor is null then raise exception 'Oturum açman gerekiyor.'; end if;

  if action='create' then
    if input is null or char_length(input) not between 2 and 20 or input ~ '[[:cntrl:]]' then
      raise exception 'Takma adın 2–20 karakter olmalı.';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(actor::text,15));
    if (select count(*) from game.rooms where host=actor and created_at>now()-interval '1 hour')>=5 then
      raise exception 'Bir saat içinde en fazla beş oda açabilirsin.';
    end if;
    delete from game.rooms where touched_at<now()-interval '2 days'
      and game.rooms.code in (select expired.code from game.rooms expired
        where expired.touched_at<now()-interval '2 days' limit 30 for update skip locked);
    loop
      select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',1+floor(random()*32)::int,1),'')
        into chosen_code from generate_series(1,6);
      insert into game.rooms(code,host) values (chosen_code,actor)
        on conflict do nothing returning game.rooms.code into inserted;
      exit when inserted is not null;
    end loop;
    insert into game.players(room,uid,name,ready) values (chosen_code,actor,input,true);
    insert into public.kg_signal(code) values (chosen_code);
    return game.snapshot(chosen_code,actor);
  end if;

  if chosen_code is null or chosen_code !~ '^[A-HJ-NP-Z2-9]{6}$' then raise exception 'Altı karakterli bir oda kodu gir.'; end if;
  select * into r from game.rooms where game.rooms.code=chosen_code for update;
  if not found then raise exception 'Bu kodla eşleşen bir oda bulunamadı.'; end if;
  select * into me from game.players where room=chosen_code and uid=actor;
  if not found then
    if action<>'join' then raise exception 'Bu odaya önce katılmalısın.'; end if;
    if r.phase<>'lobby' then raise exception 'Bu oyun çoktan başladı.'; end if;
    if input is null or char_length(input) not between 2 and 20 or input ~ '[[:cntrl:]]' then
      raise exception 'Takma adın 2–20 karakter olmalı.';
    end if;
    if (select count(*) from game.players where room=chosen_code)>=12 then raise exception 'Oda dolu.'; end if;
    if exists(select 1 from game.players where room=chosen_code and lower(name)=lower(input)) then
      raise exception 'Bu takma ad odada kullanılıyor.';
    end if;
    insert into game.players(room,uid,name) values (chosen_code,actor,input);
    perform game.touch(chosen_code);
    return game.snapshot(chosen_code,actor);
  end if;

  perform game.advance(chosen_code);
  select * into r from game.rooms where game.rooms.code=chosen_code;
  select * into me from game.players where room=chosen_code and uid=actor;

  if action in ('join','sync') then return game.snapshot(chosen_code,actor); end if;
  -- A delayed command returns the refreshed state and cannot affect a later phase.
  if expected_stage is distinct from r.stage then
    return game.snapshot(chosen_code,actor) || jsonb_build_object('notice','Aşama değişti. Durumu güncelledik.');
  end if;

  case action
    when 'ready' then
      if r.phase<>'lobby' then raise exception 'Oyun başladı.'; end if;
      update game.players set ready=not ready where room=chosen_code and uid=actor and uid<>r.host;
    when 'pace' then
      if r.phase<>'lobby' or r.host<>actor or input is null or input not in ('45','75','120') then
        raise exception 'Süreyi bekleme odasında sadece kurucu değiştirebilir.';
      end if;
      update game.rooms set pace=input::int where game.rooms.code=chosen_code;
    when 'leave' then
      if r.phase not in ('lobby','finished') then return '{}'::jsonb; end if;
      delete from game.players where room=chosen_code and uid=actor;
      if not exists(select 1 from game.players where room=chosen_code) then
        delete from game.rooms where game.rooms.code=chosen_code;
      else
        if r.host=actor then
          update game.rooms set host=(select uid from game.players where room=chosen_code order by seat limit 1)
            where game.rooms.code=chosen_code;
          update game.players set ready=true where room=chosen_code and uid=(select host from game.rooms where game.rooms.code=chosen_code);
        end if;
        perform game.touch(chosen_code);
      end if;
      return '{}'::jsonb;
    when 'start' then
      if r.phase<>'lobby' or r.host<>actor then raise exception 'Oyunu sadece oda kurucusu başlatabilir.'; end if;
      select count(*) into n from game.players where room=chosen_code;
      if n<4 or exists(select 1 from game.players where room=chosen_code and not ready) then
        raise exception 'Başlamak için en az 4 oyuncu olmalı ve herkes hazır olmalı.';
      end if;
      vampires := case when n>=11 then 3 when n>=7 then 2 else 1 end;
      with shuffled as (
        select uid,row_number() over (order by random()) as position from game.players where room=chosen_code
      )
      update game.players p set role=case
        when position<=vampires then 'vampire' when position=vampires+1 then 'seer'
        when position=vampires+2 and n>=5 then 'guard' else 'villager' end
        from shuffled where p.room=chosen_code and p.uid=shuffled.uid;
      update game.rooms set phase='night',stage=stage+1,round=1,
        deadline=clock_timestamp()+make_interval(secs=>greatest(25,pace*2/3)) where game.rooms.code=chosen_code;
      perform game.log(chosen_code,'İlk gece başladı. Roller dağıtıldı.');
    when 'reset' then
      if r.phase<>'finished' or r.host<>actor then raise exception 'Yeni turu oda kurucusu açabilir.'; end if;
      delete from game.feed where room=chosen_code;
      update game.players set role=null,target=null,vision=null,last_guard=null,alive=true,ready=(uid=actor) where room=chosen_code;
      update game.rooms set phase='lobby',round=0,stage=stage+1,winner=null where game.rooms.code=chosen_code;
    when 'target' then
      if not me.alive or (r.phase<>'vote' and (r.phase<>'night' or me.role='villager')) then
        raise exception 'Bu aşamada hedef seçemezsin.';
      end if;
      if coalesce(input,'')='' then
        update game.players set target=null where room=chosen_code and uid=actor;
      else
        select * into subject from game.players where room=chosen_code and uid::text=input and alive;
        if not found or (subject.uid=actor and (r.phase='vote' or me.role<>'guard'))
          or (r.phase='night' and me.role='vampire' and subject.role='vampire')
          or (r.phase='night' and me.role='guard' and subject.uid=me.last_guard) then
          raise exception 'Bu oyuncuyu seçemezsin.';
        end if;
        update game.players set target=subject.uid where room=chosen_code and uid=actor;
      end if;
    when 'chat' then
      if input is null or char_length(input) not between 1 and 320 or input ~ '[[:cntrl:]]' then
        raise exception 'Mesajın 1–320 karakter olmalı.';
      end if;
      channel_name := case when r.phase in ('lobby','finished') then 'public'
        when not me.alive then 'ghost'
        when r.phase in ('day','vote') then 'public'
        when r.phase='night' and me.role='vampire' then 'vampire' end;
      if channel_name is null then raise exception 'Meydan gece boyunca sessiz.'; end if;
      if exists(select 1 from game.feed where room=chosen_code and uid=actor and sent_at>clock_timestamp()-interval '800 milliseconds') then
        raise exception 'Bir sonraki mesajı göndermeden önce kısa bir an bekle.';
      end if;
      insert into game.feed(room,channel,author,uid,body) values (chosen_code,channel_name,me.name,actor,input);
    else raise exception 'Bu işlem kullanılamıyor.';
  end case;

  perform game.touch(chosen_code);
  return game.snapshot(chosen_code,actor);
end;
$$;

revoke all on function public.kg_play(text,text,text,int) from public, anon;
grant execute on function public.kg_play(text,text,text,int) to authenticated;

commit;
