-- Davet bağlantısı önizlemesi: oda kodunu bilen herkes (WhatsApp, Telegram gibi
-- uygulamaların bağlantı önizleyicileri dahil) kurucunun adını, kişi sayısını ve
-- odanın durumunu görebilir. Rol, hedef ve oy gibi oyun bilgileri dönmez.
begin;

create or replace function public.kg_preview(room_code text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'host', (select p.name from game.players p where p.room = r.code and p.uid = r.host),
    'players', (select count(*) from game.players p where p.room = r.code),
    'phase', r.phase
  )
  from game.rooms r
  where r.code = upper(room_code)
    and room_code ~* '^[A-HJ-NP-Z2-9]{6}$'
    and not game.room_expired(r);
$$;

revoke all on function public.kg_preview(text) from public;
grant execute on function public.kg_preview(text) to anon, authenticated;

commit;
