# Kızıl Gece

Aynı ortamda arkadaşlarla telefon üzerinden oynanan, Türkçe bir **Vampir Köylü** oyunu. 4–12 kişi aynı özel odaya davet bağlantısı veya altı karakterli kod ile girer.

## Oyun

- Oda kurucusu gündüz süresini seçer. Herkes hazır olduğunda roller gizlice dağıtılır.
- Oyuncu sayısına göre 1–3 vampir vardır. Her oyunda bir Kâhin, 5 ve üzeri oyuncuda bir Bekçi bulunur. Kalan oyuncular Köylüdür.
- Gece yaşayan herkes gizli kartını açıp bir oyuncu seçer. Köylünün seçimi gece sonucunu etkilemez. Vampirler hedef belirler, Kâhin birinin tarafını öğrenir, Bekçi birini korur.
- Gündüz yaşayanlar yüz yüze tartışır. Gizli oylamada en çok oyu tek başına alan elenir. Eşitlikte kimse elenmez.
- Son vampir elenirse Köy kazanır. Yaşayan vampir sayısı diğer yaşayanların sayısına ulaşırsa Vampirler kazanır. Zafer koşulu 12 turda oluşmazsa oyun berabere biter.
- Elenenler oyunu telefonlarından izleyebilir. Oyun sonunda roller açılır ve oda kurucusu yeni tur başlatabilir.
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
2. `supabase/migrations/` altındaki dosyaları sıra ile uygula. Supabase CLI ile `supabase db push` komutunu kullanabilir veya proje SQL Editor’ında dosyaları birer kez çalıştırabilirsin.
3. GitHub reposunda **Settings → Secrets and variables → Actions → Variables** bölümüne `VITE_SUPABASE_URL` ve `VITE_SUPABASE_PUBLISHABLE_KEY` ekle. Sadece tarayıcıya açık publishable anahtarı kullan.
4. **Settings → Pages → Source** için **GitHub Actions** seç. `main` dalına gönderilen güncellemeler siteyi yayımlar. Ayarlar sonradan eklendiyse GitHub Pages iş akışını yeniden çalıştır.

Tarayıcı yalnızca kendisine sunulan oda görünümünü alır. İlk kaynak Postgres'tir. İşlemler üye kimliğini, aşamayı ve hedefi veritabanında doğrular ve oda satırını kilit altında günceller. Realtime aboneliği oda üyelerine güncelleme sinyali yollar. Rol ve oy verileri için her oyuncuya ayrı görünüm hesaplanır. Oyunculara yalnızca oyun olayları iletilir.

Kapak görseli OpenAI'nin yerleşik görsel üretim aracıyla, “Moonlit remote medieval Anatolian mountain village […] enormous dark crimson blood moon […] tactile painterly high-end game key art” istemiyle oyuna özel üretildi. Dosya `public/images/kasaba.webp` konumunda.

Gündüz aşamasındaki meclis görseli OpenAI’nin yerleşik görsel üretim aracıyla, “Interior of a medieval Anatolian mountain village council hall at first light […] five villagers […] sit around it in discussion” istemiyle üretildi. Dosya `public/images/meclis-650.webp` konumunda. Dört gizli rol portresi de aynı araçla, dört ayrı Anadolu karakterinin yer aldığı bir portre dizilimi istemiyle üretildi. Dosya `public/images/roller.webp` konumunda.
