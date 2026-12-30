// Kızıl Gece davet bağlantıları (Cloudflare Worker)
//   donnerzeus.com/k/ABC123            → donnerzeus.com/kizil-gece/?oda=ABC123
//   donnerzeus.com/kizil-gece/?oda=…   → sayfa aynen gelir, yalnızca paylaşım önizlemesi
//                                        (og:title, og:description) odaya göre yazılır.
// Rotalar: donnerzeus.com/k/*  ve  donnerzeus.com/kizil-gece/*

const SUPABASE_URL = 'https://ddlbfqfwvfxrlmvxvuhv.supabase.co';
const SUPABASE_KEY = 'sb_publishable_bF0EfaxrJvYRTA27lRbBFQ_oEXGYRqy'; // herkese açık anahtar
const GAME_PATH = '/kizil-gece/';
const CODE = /^[A-HJ-NP-Z2-9]{6}$/;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    const short = url.pathname.match(/^\/k\/([A-Za-z0-9]{6})\/?$/);
    if (short) {
      const code = short[1].toUpperCase();
      if (!CODE.test(code)) return Response.redirect(url.origin + GAME_PATH, 302);
      return Response.redirect(`${url.origin}${GAME_PATH}?oda=${code}`, 302);
    }

    const code = (url.searchParams.get('oda') || '').toUpperCase();
    const page = await fetch(request);
    const isHtml = (page.headers.get('content-type') || '').includes('text/html');
    if (!CODE.test(code) || !isHtml || !page.ok) return page;

    const room = await preview(code, ctx);
    const players = room ? Number(room.players) || 0 : 0;
    const title = room?.host
      ? `${room.host} seni Kızıl Gece odasına çağırıyor`
      : `Kızıl Gece · ${code} odasına davet`;
    const description = !room
      ? 'Telefonla oynanan 4–12 kişilik Vampir Köylü. Bağlantıya dokun, adını yaz, odaya katıl.'
      : room.phase === 'lobby'
        ? `Oda ${code} · ${players}/12 kişi lobide. Bağlantıya dokun, adını yaz, katıl.`
        : `Oda ${code} · ${players} kişi · Oyun sürüyor.`;
    const shareUrl = `${url.origin}/k/${code}`;

    const setContent = (value) => ({ element(el) { el.setAttribute('content', value); } });
    return new HTMLRewriter()
      .on('meta[property="og:title"]', setContent(title))
      .on('meta[property="og:description"]', setContent(description))
      .on('meta[name="description"]', setContent(description))
      .on('meta[property="og:url"]', setContent(shareUrl))
      .on('meta[property="og:image"]', {
        element(el) {
          const img = el.getAttribute('content') || '';
          el.setAttribute('content', img.replace('https://donnerzeus.github.io', url.origin));
        },
      })
      .transform(page);
  },
};

async function preview(code, ctx) {
  const cache = caches.default;
  const key = new Request(`https://kg-preview.internal/${code}`);
  const hit = await cache.match(key);
  if (hit) return hit.json();
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/kg_preview`, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ room_code: code }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    ctx.waitUntil(cache.put(key, new Response(JSON.stringify(data), {
      headers: { 'content-type': 'application/json', 'cache-control': 'max-age=30' },
    })));
    return data;
  } catch {
    return null;
  }
}
