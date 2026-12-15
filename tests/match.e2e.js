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
const names = ['Leyla', 'Deniz', 'Ozan', 'Ece', 'Kerem', 'Mert'];
const errors = [];
const phoneWidths = [390, 360, 430, 375, 320, 390];
const waitText = (page, selector, text) => page.locator(selector).filter({ hasText: text }).waitFor({ timeout: 10000 });

try {
  const pages = await Promise.all(names.map(async (name, index) => {
    const context = await browser.newContext({
      viewport: { width: phoneWidths[index], height: 844 },
      isMobile: true, hasTouch: true, reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    return { page, name };
  }));

  const host = pages[0].page;
  await host.goto(origin);
  await host.locator('#nickname').fill(names[0]);
  await host.locator('#entry-submit').click();
  await waitText(host, '#phase-title', 'Bekleme odası');
  await host.locator('#home').waitFor({ state: 'hidden' });
  await host.locator('#phase-track').waitFor({ state: 'hidden' });
  const invite = new URL(host.url());
  assert.equal(invite.hash, '');
  const roomCode = invite.searchParams.get('oda');
  assert.match(roomCode, /^[A-HJ-NP-Z2-9]{6}$/);
  await waitText(host, '#live', 'Canlı');
  await host.locator('#pace').selectOption('45');
  await waitText(host, '#seat-count', '1 / 12');

  // Verify QR code modal
  await host.locator('#qr-open').click();
  await host.locator('#qr-dialog').waitFor({ state: 'visible' });
  assert.equal(await host.locator('#qr-frame svg').count(), 1);
  assert.equal(await host.locator('#qr-code-text').textContent(), roomCode);
  await host.locator('#qr-dialog .close').click();
  await host.locator('#qr-dialog').waitFor({ state: 'hidden' });

  // Verify 3-tab guide inside room
  await host.locator('#guide-open').click();
  await host.locator('#guide').waitFor({ state: 'visible' });
  await host.locator('[data-guide-tab="roles"]').click();
  await waitText(host, '#guide-content', 'Bu oyunda');
  await host.locator('[data-guide-tab="balance"]').click();
  await waitText(host, '#guide-content', '15 dakika');
  await host.locator('#guide .close').click();

  // Verify sound toggle
  assert.equal(await host.locator('#sound-toggle').getAttribute('aria-pressed'), 'false');
  await host.locator('#sound-toggle').click();
  assert.equal(await host.locator('#sound-toggle').getAttribute('aria-pressed'), 'true');
  await host.locator('#sound-toggle').click();
  assert.equal(await host.locator('#sound-toggle').getAttribute('aria-pressed'), 'false');

  // Remaining 5 phones join (6 total so Avcı unlocks!)
  await Promise.all(pages.slice(1).map(async ({ page, name }) => {
    await page.goto(invite.href);
    await page.locator('#nickname').fill(name);
    await page.locator('#entry-submit').click();
    await waitText(page, '#phase-title', 'Bekleme odası');
    await page.getByRole('button', { name: 'Hazırım', exact: true }).click();
    await page.getByRole('button', { name: 'Hazır değilim', exact: true }).waitFor();
  }));
  await waitText(host, '#seat-count', '6 / 12');

  // Verify lineup preview shows Avcı unlocked at 6 players in Dengeli preset
  await waitText(host, '.lineup-pills', 'Avcı');
  const mobile = pages[4].page;
  await waitText(mobile, '.lineup-pills', 'Avcı');

  // Test host preset switch (Klasik removes Avcı, Dengeli brings it back)
  await host.getByRole('button', { name: 'Klasik', exact: true }).click();
  await host.waitForFunction(() => !document.querySelector('.lineup-pills')?.textContent.includes('Avcı'));
  await host.getByRole('button', { name: 'Dengeli', exact: true }).click();
  await waitText(host, '.lineup-pills', 'Avcı');

  // Verify no horizontal overflow and no chat UI across all 6 phones (320–430px)
  for (const { page } of pages) {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.locator('#chat, #message, #feed-tabs').count(), 0);
  }
  if (process.env.KG_TEST_SCREENSHOTS) {
    await mkdir(process.env.KG_TEST_SCREENSHOTS, { recursive: true });
    await host.screenshot({ path: process.env.KG_TEST_SCREENSHOTS + '/lobi-ayarlar.png', fullPage: true });
  }
  console.log('Six phones (320–430px), QR modal, 3-tab guide, sound toggle and live role presets verified.');

  // Security + empty-room grace period + kick checks via API client
  const stranger = createClient(supabaseUrl, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  assert.equal((await stranger.auth.signInAnonymously()).error, null);
  const intruder = await stranger.from('kg_signal').select('code,rev').eq('code', roomCode);
  assert.equal(intruder.error, null);
  assert.deepEqual(intruder.data, []);
  const denied = await stranger.rpc('kg_play', { action: 'sync', room_code: roomCode });
  assert.equal(denied.error.code, 'P0001');

  // Verify empty-room grace period: sole creator leaves, then reclaims same room code!
  const graceRoom = await stranger.rpc('kg_play', { action: 'create', value: 'API kontrolü' });
  assert.equal(graceRoom.error, null);
  const apiRoomCode = graceRoom.data.room.code;
  const oldChat = await stranger.rpc('kg_play', {
    action: 'chat', room_code: apiRoomCode, expected_stage: 0, value: 'Do not store this',
  });
  assert.equal(oldChat.error.code, 'P0001');
  assert.match(oldChat.error.message, /işlem kullanılamıyor/);
  assert.equal((await stranger.rpc('kg_play', { action: 'leave', room_code: apiRoomCode, expected_stage: 0 })).error, null);
  const reclaimed = await stranger.rpc('kg_play', { action: 'join', room_code: apiRoomCode, value: 'Geri Dönen' });
  assert.equal(reclaimed.error, null);
  assert.equal(reclaimed.data.room.code, apiRoomCode);
  assert.equal(reclaimed.data.people[0].ready, true);
  assert.equal((await stranger.rpc('kg_play', { action: 'leave', room_code: apiRoomCode, expected_stage: reclaimed.data.room.stage })).error, null);
  console.log('RLS isolation, removed chat rejection and empty-room grace reclaim verified.');

  // Start 6-player match (1 Vampir, 1 Kâhin, 1 Bekçi, 1 Avcı, 2 Köylü)
  await host.getByRole('button', { name: 'Oyunu başlat', exact: true }).click();
  await Promise.all(pages.map(({ page }) => waitText(page, '#phase-title', 'Gece çöktü')));
  await waitText(host, '#phase-track [aria-current="step"]', 'Gece');
  assert.equal(await host.locator('#recap-panel').isVisible(), false);

  const assigned = await Promise.all(pages.map(async (player) => {
    await player.page.locator('#private-role').waitFor({ state: 'hidden' });
    assert.equal(await player.page.locator('.role-name').count(), 0);
    await player.page.getByRole('button', { name: 'Gizli kartı aç', exact: true }).click();
    await player.page.locator('#private-role').waitFor({ state: 'visible' });
    assert.equal(await player.page.locator('#private-role .target-list button').count(), names.length);
    return { ...player, role: await player.page.locator('.role-name').textContent() };
  }));
  assert.deepEqual(
    assigned.map(({ role }) => role).sort(),
    ['Avcı', 'Bekçi', 'Köylü', 'Köylü', 'Kâhin', 'Vampir'].sort(),
  );
  const vamp = assigned.find(({ role }) => role === 'Vampir');
  const seer = assigned.find(({ role }) => role === 'Kâhin');
  const citizen = assigned.find(({ role }) => role === 'Köylü');

  for (const player of assigned) {
    const roster = await player.page.locator('.player-tag').allTextContents();
    assert.equal(roster.filter((line) => /Vampir|Bekçi|Kâhin|Köylü|Avcı/.test(line)).length, 0);
  }
  if (process.env.KG_TEST_SCREENSHOTS) {
    await host.screenshot({ path: process.env.KG_TEST_SCREENSHOTS + '/gizli-gece.png' });
  }

  await Promise.all(assigned.map(async ({ page, role, name }) => {
    const target = role === 'Vampir' || role === 'Bekçi' ? citizen.name : vamp.name;
    assert.notEqual(target, name);
    await page.locator('#private-role').getByRole('button', { name: target, exact: true }).click();
    await page.locator('#private-role').waitFor({ state: 'hidden' });
    await waitText(page, '#role-content .panel-hint', 'Seçimin alındı.');
  }));
  assert.equal(await host.locator('#room').getAttribute('data-phase'), 'night');
  console.log('All 6 roles (including Avcı) selected once, cards closed and night timer stayed active.');

  await Promise.all(pages.map(({ page }) => page.locator('#phase-title').filter({ hasText: 'Şafak söktü' }).waitFor({ timeout: 38000 })));
  await seer.page.getByRole('button', { name: 'Rol kartını aç', exact: true }).click();
  await waitText(seer.page, '#private-content', `${vamp.name}: Vampir`);
  await seer.page.getByRole('button', { name: 'Rolü gizle', exact: true }).click();
  await waitText(host, '#phase-track [aria-current="step"]', 'Gündüz');
  await waitText(citizen.page, '#seat-count', '6 yaşayan');
  await waitText(host, '#event-latest', 'Şafak söktü. Geceyi herkes atlattı.');
  await mobile.reload();
  await waitText(mobile, '#event-latest', 'Şafak söktü. Geceyi herkes atlattı.');
  await waitText(mobile, '#phase-title', 'Şafak söktü');
  await mobile.locator('#private-role').waitFor({ state: 'hidden' });
  console.log('Guard save, Seer private vision and mobile reload rejoin verified.');

  if (process.env.KG_TEST_SCREENSHOTS) {
    await host.evaluate(() => window.scrollTo(0, 0));
    await mobile.evaluate(() => window.scrollTo(0, 0));
    await host.screenshot({ path: process.env.KG_TEST_SCREENSHOTS + '/gunduz.png', fullPage: true });
    await mobile.screenshot({ path: process.env.KG_TEST_SCREENSHOTS + '/gunduz-320.png', fullPage: true });
  }

  // Test early-to-vote (majority of 6 = 4 living players click "Oylamaya geç")
  await Promise.all(assigned.slice(0, 4).map(async ({ page }) => {
    await page.locator('button[data-action="skip_day"]').click();
  }));
  await Promise.all(pages.map(({ page }) => page.locator('#phase-title').filter({ hasText: 'Meydan oylaması' }).waitFor({ timeout: 10000 })));
  await waitText(mobile, '#phase-track [aria-current="step"]', 'Oylama');
  console.log('Early-to-vote majority transition skipped day wait cleanly.');

  // Vote out the Vampire
  await Promise.all(assigned.filter(({ role }) => role !== 'Vampir').map(async ({ page }) => {
    const choice = page.getByRole('button', { name: vamp.name, exact: true });
    await choice.click();
    await choice.and(page.locator('[aria-pressed="true"]')).waitFor();
  }));
  await Promise.all(pages.map(({ page }) => page.locator('#phase-title').filter({ hasText: 'Köylüler kazandı' }).waitFor({ timeout: 31000 })));
  await waitText(host, '.players', 'Vampir');
  await host.locator('#phase-track').waitFor({ state: 'hidden' });

  // Verify end-of-match recap panel appeared with real night + vote details!
  await host.locator('#recap-panel').waitFor({ state: 'visible' });
  await waitText(host, '#recap-list', 'Bekçi kurtardı');
  await waitText(host, '#recap-list', 'kasabadan sürüldü');
  if (process.env.KG_TEST_SCREENSHOTS) {
    await host.evaluate(() => window.scrollTo(0, 0));
    await host.screenshot({ path: process.env.KG_TEST_SCREENSHOTS + '/mac-sonu-ozet.png', fullPage: true });
  }

  // Replay, test host kick of 6th player, then host transfer
  await host.getByRole('button', { name: 'Yeni tur aç', exact: true }).click();
  await waitText(mobile, '#phase-title', 'Bekleme odası');
  await host.getByRole('button', { name: `${names[5]} oyuncusunu çıkar`, exact: true }).click();
  await waitText(host, '#seat-count', '5 / 12');
  await waitText(pages[5].page, '#entry-status', 'önce katılmalısın');

  await host.getByRole('button', { name: 'Odadan çık', exact: true }).click();
  await waitText(mobile, '#seat-count', '4 / 12');
  await host.locator('#home').waitFor({ state: 'visible' });
  await waitText(mobile, '.players', 'Kurucu');
  assert.deepEqual(errors, []);
  console.log('Voting, victory, match recap timeline, host kick, host transfer and zero browser errors verified.');
} finally {
  await browser.close();
}
