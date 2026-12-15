# Kızıl Gece

Arkadaşlarla oynanan, Türkçe ve tarayıcı tabanlı bir **Vampir Köylü** oyunu. 4–12 kişi aynı özel odaya davet bağlantısı veya altı karakterli kod ile girer.

## Oyun

- Oda kurucusu gündüz süresini seçer. Herkes hazır olduğunda roller gizlice dağıtılır.
- Oyuncu sayısına göre 1–3 vampir vardır. Her oyunda bir Kâhin, 5 ve üzeri oyuncuda bir Bekçi bulunur. Kalan oyuncular Köylüdür.
- Gece vampirler kendi aralarında yazışıp hedef seçer. Kâhin birinin tarafını öğrenir. Bekçi birini korur ve aynı kişiyi iki gece üst üste koruyamaz.
- Gündüz yaşayanlar aynı meydanda konuşur. Gizli oylamada en çok oyu tek başına alan elenir. Eşitlikte kimse elenmez.
- Son vampir elenirse Köy kazanır. Yaşayan vampir sayısı diğer yaşayanların sayısına ulaşırsa Vampirler kazanır. Zafer koşulu 12 turda oluşmazsa oyun berabere biter.
- Elenenler oyunu izleyip kendi sohbetlerinde konuşabilir. Oyun sonunda roller açılır ve oda kurucusu yeni tur başlatabilir.
- Sayfa yenilendiğinde tarayıcıdaki misafir oturumu ile aynı odaya dönülür. Oyun sürerken ayrılan oyuncu, aynı tarayıcıdan davet koduyla yeniden katılabilir.

## Yerel geliştirme

Node.js 22.12+ ve Docker gerekir.

```sh
npm ci
npx supabase start
npx supabase status
cp .env.example .env.local
npm run dev
```

`.env.local` dosyasına Supabase'in **Project URL** ve **Publishable key** değerlerini koy. Yerel proje anonim oturumları yapılandırmadan açar. `npm run check && npm test && npm run build` ile hızlı kontrolleri çalıştır.

## GitHub Pages ve Supabase

1. Bir Supabase projesi oluştur ve Authentication → Sign In / Providers bölümünde **Anonymous Sign-Ins** seçeneğini aç.
2. `supabase/migrations/202612150001_game.sql` dosyasını proje SQL Editor'ında bir kez çalıştır. Aynı dosya Supabase CLI ile `supabase db push` kullanılarak da uygulanabilir.
3. GitHub reposunda **Settings → Secrets and variables → Actions → Variables** bölümüne `VITE_SUPABASE_URL` ve `VITE_SUPABASE_PUBLISHABLE_KEY` ekle. Sadece tarayıcıya açık publishable anahtarı kullan.
4. **Settings → Pages → Source** için **GitHub Actions** seç. `main` dalına gönderilen güncellemeler siteyi yayımlar. Ayarlar sonradan eklendiyse GitHub Pages iş akışını yeniden çalıştır.

Tarayıcı yalnızca kendisine sunulan oda görünümünü alır. İlk kaynak Postgres'tir. İşlemler üye kimliğini, aşamayı ve hedefi veritabanında doğrular ve oda satırını kilit altında günceller. Realtime aboneliği oda üyelerine güncelleme sinyali yollar. Rol, oy ve sohbet verileri için her oyuncuya ayrı görünüm hesaplanır.

Kapak görseli OpenAI'nin yerleşik görsel üretim aracıyla, “Moonlit remote medieval Anatolian mountain village […] enormous dark crimson blood moon […] tactile painterly high-end game key art” istemiyle oyuna özel üretildi. Dosya `public/images/kasaba.webp` konumunda.

Oyun akışındaki meclis görseli OpenAI’nin yerleşik görsel üretim aracıyla, “Interior of a medieval Anatolian mountain village council hall at first light […] five villagers […] sit around it in discussion” istemiyle üretildi. Dosya `public/images/meclis.webp` konumunda.
