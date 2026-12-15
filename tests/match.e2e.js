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
const phoneWidths = [390, 360, 430, 375, 320];
const waitText = (page, selector, text) => page.locator(selector).filter({ hasText: text }).waitFor({ timeout: 8000 });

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
  await host.locator('#home').waitFor({state:'hidden'});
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
  for (const { page } of pages) {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.locator('#chat, #message, #feed-tabs').count(), 0);
  }
  console.log('Five independent phones (320–430px) joined the same room without overflow or chat controls.');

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
  const testRoom = await stranger.rpc('kg_play', { action: 'create', value: 'API kontrolü' });
  assert.equal(testRoom.error, null);
  const apiRoomCode = testRoom.data.room.code;
  const oldChat = await stranger.rpc('kg_play', {
    action: 'chat', room_code: apiRoomCode, expected_stage: 0, value: 'Do not store this',
  });
  assert.equal(oldChat.error.code, 'P0001');
  assert.match(oldChat.error.message, /işlem kullanılamıyor/);
  assert.deepEqual((await stranger.rpc('kg_play', { action: 'sync', room_code: apiRoomCode })).data.feed, []);
  assert.equal((await stranger.rpc('kg_play', { action: 'leave', room_code: apiRoomCode, expected_stage: 0 })).error, null);


  await host.getByRole('button', { name: 'Oyunu başlat', exact: true }).click();
  await Promise.all(pages.map(({ page }) => waitText(page, '#phase-title', 'Gece çöktü')));
  await waitText(host, '#phase-track [aria-current="step"]', 'Gece');
  const assigned = await Promise.all(pages.map(async (player) => {
    await player.page.locator('#private-role').waitFor({ state: 'hidden' });
    assert.equal(await player.page.locator('.role-name').count(), 0);
    await player.page.getByRole('button', { name: 'Gizli kartı aç', exact: true }).click();
    await player.page.locator('#private-role').waitFor({ state: 'visible' });
    assert.equal(await player.page.locator('#private-role .target-list button').count(), names.length);
    return { ...player, role: await player.page.locator('.role-name').textContent() };
  }));
  assert.deepEqual(assigned.map(({ role }) => role).sort(), ['Bekçi','Köylü','Köylü','Kâhin','Vampir'].sort());
  const vamp = assigned.find(({ role }) => role === 'Vampir');
  const seer = assigned.find(({ role }) => role === 'Kâhin');
  const citizen = assigned.find(({ role }) => role === 'Köylü');
  for (const player of assigned) {
    const roster = await player.page.locator('.player-tag').allTextContents();
    assert.equal(roster.filter((line) => /Vampir|Bekçi|Kâhin|Köylü/.test(line)).length, 0);
  }
  if (process.env.KG_TEST_SCREENSHOTS) {
    await mkdir(process.env.KG_TEST_SCREENSHOTS, { recursive: true });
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
  console.log('Every role selected once, cards closed, the night timer remained active and removed chat commands were rejected.');

  await Promise.all(pages.map(({ page }) => page.locator('#phase-title').filter({ hasText: 'Şafak söktü' }).waitFor({ timeout: 38000 })));
  await seer.page.getByRole('button', { name: 'Rol kartını aç', exact: true }).click();
  await waitText(seer.page, '#private-content', `${vamp.name}: Vampir`);
  await seer.page.getByRole('button', { name: 'Rolü gizle', exact: true }).click();
  await waitText(host, '#phase-track [aria-current="step"]', 'Gündüz');
  await waitText(citizen.page, '#seat-count', '5 yaşayan');
  await waitText(host, '#event-latest', 'Şafak söktü. Geceyi herkes atlattı.');
  await mobile.reload();
  await waitText(mobile, '#event-latest', 'Şafak söktü. Geceyi herkes atlattı.');
  await waitText(mobile, '#phase-title', 'Şafak söktü');
  await mobile.locator('#private-role').waitFor({ state: 'hidden' });
  console.log('Decoy selections were harmless, the guard saved the target, the seer result stayed private and reload rejoined.');
  if (process.env.KG_TEST_SCREENSHOTS) {
    await mkdir(process.env.KG_TEST_SCREENSHOTS, { recursive: true });
    await host.evaluate(() => window.scrollTo(0, 0));
    await mobile.evaluate(() => window.scrollTo(0, 0));
    await host.screenshot({ path: process.env.KG_TEST_SCREENSHOTS + '/gunduz.png', fullPage: true });
    await mobile.screenshot({ path: process.env.KG_TEST_SCREENSHOTS + '/gunduz-320.png', fullPage: true });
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
  await host.locator('#home').waitFor({state:'visible'});
  await waitText(mobile, '.players', 'Kurucu');
  assert.deepEqual(errors, []);
  console.log('Voting, shared victory, replay, host transfer and zero browser runtime errors verified.');
} finally {
  await browser.close();
}
