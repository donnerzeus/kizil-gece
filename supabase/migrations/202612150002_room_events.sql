begin;

-- Only system events are sent to players. Historical chat rows stay private.
-- All living players can pick at night. Only role-specific resolution affects the game.
create or replace function game.snapshot(room_code text, actor uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare r game.rooms; me game.players;
begin
  select * into r from game.rooms where code=room_code;
  select * into me from game.players where room=room_code and uid=actor;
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
      select id, channel, body from game.feed
      where room=room_code and channel='log'
      order by id desc limit 40
    ) lines)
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
  n int; vampires int; inserted text;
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
      if not me.alive or r.phase not in ('night','vote') then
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
    else raise exception 'Bu işlem kullanılamıyor.';
  end case;

  perform game.touch(chosen_code);
  return game.snapshot(chosen_code,actor);
end;
$$;

commit;
