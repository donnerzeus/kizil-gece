import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createClient } from '@supabase/supabase-js';

const origin = process.env.KG_GAME_TEST_URL || 'http://127.0.0.1:5173';
const supabaseUrl = process.env.VITE_SUPABASE_URL;
const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const browser = await chromium.launch({
  executablePath: process.env.KG_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
});
const names = ['Leyla', 'Deniz', 'Ozan', 'Ece', 'Kerem'];
const errors = [];
const waitText = (page, selector, text) => page.locator(selector).filter({ hasText: text }).waitFor({ timeout: 8000 });

try {
  const pages = await Promise.all(names.map(async (name, index) => {
    const context = await browser.newContext(index === 4 ? { viewport: { width: 390, height: 844 } } : {});
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    return { page, name };
  }));
  const host = pages[0].page;
  await host.goto(origin);
  await host.getByRole('link', { name: 'Oyun akışını gör' }).click();
  assert.equal(new URL(host.url()).hash, '#akis');
  await host.locator('#nickname').fill(names[0]);
  await host.locator('#entry-submit').click();
  await waitText(host, '#phase-title', 'Bekleme odası');
  await host.locator('#akis').waitFor({state:'hidden'});
  await host.locator('#phase-track').waitFor({state:'hidden'});
  const invite = new URL(host.url());
  assert.equal(invite.hash, '');
  const roomCode = invite.searchParams.get('oda');
  assert.match(roomCode, /^[A-HJ-NP-Z2-9]{6}$/);
  await waitText(host, '#live', 'Canlı');
  await host.locator('#pace').selectOption('45');
  await waitText(host, '#seat-count', '1 / 12');

  await Promise.all(pages.slice(1).map(async ({ page, name }) => {
    await page.goto(invite.href);
    await page.locator('#nickname').fill(name);
    await page.locator('#entry-submit').click();
    await waitText(page, '#phase-title', 'Bekleme odası');
    await page.getByRole('button', { name: 'Hazırım', exact: true }).click();
    await page.getByRole('button', { name: 'Hazır değilim', exact: true }).waitFor();
  }));
  await waitText(host, '#seat-count', '5 / 12');
  const mobile = pages.at(-1).page;
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log('Five isolated browser sessions joined the same room, one at mobile width.');

  const stranger = createClient(supabaseUrl, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  assert.equal((await stranger.auth.signInAnonymously()).error, null);
  const intruder = await stranger.from('kg_signal').select('code,rev').eq('code', roomCode);
  assert.equal(intruder.error, null);
  assert.deepEqual(intruder.data, []);
  const denied = await stranger.rpc('kg_play', { action: 'sync', room_code: roomCode });
  assert.equal(denied.error.code, 'P0001');
  console.log('A signed-in nonmember could neither read the room nor see its Realtime signal.');

  await host.getByRole('button', { name: 'Oyunu başlat', exact: true }).click();
  await Promise.all(pages.map(({ page }) => waitText(page, '#phase-title', 'Gece çöktü')));
  await waitText(host, '#phase-track [aria-current="step"]', 'Gece');
  const assigned = await Promise.all(pages.map(async (player) => ({
    ...player, role: await player.page.locator('.role-name').textContent(),
  })));
  assert.deepEqual(assigned.map(({ role }) => role).sort(), ['Bekçi','Köylü','Köylü','Kâhin','Vampir'].sort());
  const vamp = assigned.find(({ role }) => role === 'Vampir');
  const guard = assigned.find(({ role }) => role === 'Bekçi');
  const seer = assigned.find(({ role }) => role === 'Kâhin');
  const citizen = assigned.find(({ role }) => role === 'Köylü');
  for (const player of assigned) {
    const revealed = await player.page.locator('.player-tag').allTextContents();
    assert.equal(revealed.filter((line) => /Vampir|Bekçi|Kâhin|Köylü/.test(line)).length, 1);
  }
  await vamp.page.locator('#message').fill('Karanlıktaki gizli mesaj');
  await vamp.page.getByRole('button', { name: 'Gönder', exact: true }).click();
  await waitText(vamp.page, '#feed', 'Karanlıktaki gizli mesaj');
  assert.equal(await citizen.page.getByRole('button', { name: 'Vampir fısıltısı', exact: true }).count(), 0);
  await vamp.page.getByRole('button', { name: citizen.name, exact: true }).click();
  await guard.page.getByRole('button', { name: citizen.name, exact: true }).click();
  await seer.page.getByRole('button', { name: vamp.name, exact: true }).click();
  await waitText(seer.page, '#role-content', `Seçimin · ${vamp.name}`);

  await Promise.all(pages.map(({ page }) => page.locator('#phase-title').filter({ hasText: 'Şafak söktü' }).waitFor({ timeout: 38000 })));
  await waitText(seer.page, '#role-content', `${vamp.name}: Vampir`);
  await waitText(host, '#phase-track [aria-current="step"]', 'Gündüz');
  await waitText(citizen.page, '#seat-count', '5 yaşayan');
  await host.locator('#message').fill('Meydanda toplanalım.');
  await host.getByRole('button', { name: 'Gönder', exact: true }).click();
  await waitText(mobile, '#feed', 'Meydanda toplanalım.');
  assert.equal(await mobile.getByText('Karanlıktaki gizli mesaj', { exact: true }).count(), 0);
  await mobile.reload();
  await waitText(mobile, '#feed', 'Meydanda toplanalım.');
  await waitText(mobile, '#phase-title', 'Şafak söktü');
  console.log('Night secrecy, protected player, private seer result, shared chat and refresh rejoin verified.');

  if (process.env.KG_TEST_SCREENSHOTS) {
    await mkdir(process.env.KG_TEST_SCREENSHOTS, { recursive: true });
    await host.evaluate(() => window.scrollTo(0, 0));
    await mobile.evaluate(() => window.scrollTo(0, 0));
    await host.screenshot({ path: process.env.KG_TEST_SCREENSHOTS + '/oyun.png', fullPage: true });
    await mobile.screenshot({ path: process.env.KG_TEST_SCREENSHOTS + '/mobil-oyun.png', fullPage: true });
  }

  await Promise.all(pages.map(({ page }) => page.locator('#phase-title').filter({ hasText: 'Meydan oylaması' }).waitFor({ timeout: 53000 })));
  await waitText(mobile, '#phase-track [aria-current="step"]', 'Oylama');
  await Promise.all(assigned.filter(({ role }) => role !== 'Vampir').map(async ({ page }) => {
    const choice = page.getByRole('button', { name: vamp.name, exact: true });
    await choice.click();
    await choice.and(page.locator('[aria-pressed="true"]')).waitFor();
  }));
  await Promise.all(pages.map(({ page }) => page.locator('#phase-title').filter({ hasText: 'Köylüler kazandı' }).waitFor({ timeout: 31000 })));
  await waitText(host, '.players', 'Vampir');
  await host.locator('#phase-track').waitFor({state:'hidden'});
  await host.getByRole('button', { name: 'Yeni tur aç', exact: true }).click();
  await waitText(mobile, '#phase-title', 'Bekleme odası');
  await host.getByRole('button', { name: 'Odadan çık', exact: true }).click();
  await waitText(mobile, '#seat-count', '4 / 12');
  await host.locator('#akis').waitFor({state:'visible'});
  await waitText(mobile, '.players', 'Kurucu');
  assert.deepEqual(errors, []);
  console.log('Voting, shared victory, replay, host transfer and zero browser runtime errors verified.');
} finally {
  await browser.close();
}
