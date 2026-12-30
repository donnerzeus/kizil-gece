import './style.css';
import { renderSVG } from 'uqr';
import { configured, ensureSession, play, watchRoom } from './game-api.js';
import { renderGuide } from './guide.js';
import {
  computeLineup,
  CONFIGURABLE_ROLES,
  isVampireTeam,
  maxVampiresFor,
  normalizeConfig,
  PRESETS,
  roles,
  targets,
  validCode,
} from './rules.js';
import { isSoundEnabled, playCue, setSoundEnabled } from './sound.js';

const $ = (id) => document.getElementById(id);
const privateDialog = $('private-role');
const guideDialog = $('guide');
const qrDialog = $('qr-dialog');
const headings = { lobby: 'Bekleme odası', night: 'Gece çöktü', day: 'Şafak söktü', vote: 'Meydan oylaması' };
const outcomes = {
  village: 'Köylüler kazandı',
  vampire: 'Vampirler kazandı',
  jester: 'Soytarı kazandı',
  draw: 'Oyun berabere',
};
const byMode = [...document.querySelectorAll('[data-mode]')];
let mode = 'create';
let state;
let eventSignature;
let recapSignature;
let unsubscribe;
let live = false;
let clockOffset = 0;
let lastSync = 0;
let commandPending = false;
let runningSync;
let syncAgain = false;
let entryBusy = false;
let healerMode = 'normal';
let customOpen = false;

function node(tag, label, className) {
  const element = document.createElement(tag);
  if (label !== undefined) element.textContent = label;
  if (className) element.className = className;
  return element;
}

function actionButton(text, action, value = '', className = 'secondary') {
  const button = node('button', text, className);
  button.type = 'button';
  button.dataset.action = action;
  button.dataset.value = value;
  return button;
}

function setMode(next) {
  mode = next;
  for (const button of byMode) button.setAttribute('aria-pressed', button.dataset.mode === next);
  $('code-field').hidden = next === 'create';
  $('join-code').required = next === 'join';
  $('entry-submit').firstChild.textContent = next === 'create' ? 'Oda kur ' : 'Odaya katıl ';
  if (configured) $('entry-status').textContent = '';
}

function openGuide(tab = 'rules') {
  renderGuide(guideDialog, tab, state);
  if (!guideDialog.open) guideDialog.showModal();
}

function updateSoundButton() {
  const enabled = isSoundEnabled();
  const btn = $('sound-toggle');
  btn.setAttribute('aria-pressed', String(enabled));
  btn.setAttribute('aria-label', enabled ? 'Faz sesleri açık' : 'Faz sesleri kapalı');
  btn.querySelector('use').setAttribute('href', enabled ? '#sound-on' : '#sound-off');
}

function openQrModal() {
  if (!state) return;
  const inviteUrl = inviteLink(state.room.code);
  const svgMarkup = renderSVG(inviteUrl, { border: 2 });
  const parsed = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
  const svgNode = parsed.documentElement;
  $('qr-frame').replaceChildren(document.importNode(svgNode, true));
  $('qr-code-text').textContent = state.room.code;
  qrDialog.showModal();
}

document.querySelectorAll('[data-guide]').forEach((button) => {
  button.addEventListener('click', () => openGuide(button.dataset.guide));
});
guideDialog.querySelectorAll('[data-guide-tab]').forEach((button) => {
  button.addEventListener('click', () => renderGuide(guideDialog, button.dataset.guideTab, state));
});
byMode.forEach((button) => button.addEventListener('click', () => setMode(button.dataset.mode)));
$('qr-open').addEventListener('click', openQrModal);
$('sound-toggle').addEventListener('click', () => {
  setSoundEnabled(!isSoundEnabled());
  updateSoundButton();
  $('room-status').textContent = isSoundEnabled()
    ? 'Faz geçiş sesleri açıldı (rol seçerken ses çalmaz).'
    : 'Faz geçiş sesleri kapatıldı.';
});
updateSoundButton();

// donnerzeus.com'da Cloudflare Worker kısa bağlantıyı odaya yönlendirir ve
// paylaşım önizlemesini odaya göre yazar (worker/davet.js).
function inviteLink(code) {
  return location.hostname === 'donnerzeus.com' ? `https://donnerzeus.com/k/${code}` : urlWithRoom(code);
}

function urlWithRoom(code) {
  const url = new URL(location.href);
  url.hash = '';
  if (code) url.searchParams.set('oda', code);
  else url.searchParams.delete('oda');
  return url.href;
}

function renderRoster(room, me, people) {
  const isHost = room.host === me.id;
  $('seat-count').textContent = room.phase === 'lobby'
    ? `${people.length} / 12`
    : `${people.filter((p) => p.alive).length} yaşayan`;
  $('players').replaceChildren(...people.map((person) => {
    const item = node('li');
    item.dataset.alive = person.alive;
    item.dataset.self = person.id === me.id;
    item.dataset.online = person.online !== false;
    const avatar = node('span', person.name.slice(0, 1).toLocaleUpperCase('tr'), 'avatar');
    avatar.setAttribute('aria-hidden', 'true');
    const copy = node('div', undefined, 'player-copy');
    const flags = [];
    if (person.id === room.host) flags.push('Kurucu');
    if (person.id === me.id) flags.push('Sen');
    if (room.phase === 'lobby') flags.push(person.ready ? 'Hazır' : 'Bekliyor');
    else {
      if (!person.alive) flags.push('Elendi');
      if ((room.phase === 'finished' || !person.alive) && person.role) flags.push(roles[person.role].title);
    }
    if (person.online === false && person.id !== me.id) flags.push('Bağlantı koptu');
    copy.append(
      node('span', person.name, 'player-name'),
      node('span', flags.join(' · '), `player-tag ${person.alive ? (room.phase === 'lobby' && person.ready ? 'ready' : '') : 'dead'}`),
    );
    item.append(avatar, copy);
    if (room.phase === 'lobby' && isHost && person.id !== me.id) {
      const kick = actionButton('×', 'kick', person.id, 'kick-button');
      kick.setAttribute('aria-label', `${person.name} oyuncusunu çıkar`);
      item.append(kick);
    }
    return item;
  }));
}

function renderEvents(feed) {
  const ids = feed.map(({ id }) => id).join(',');
  if (ids === eventSignature) return;
  eventSignature = ids;
  const latest = feed.at(-1);
  $('event-latest').hidden = !latest;
  $('event-latest').textContent = latest?.body ?? '';
  $('journal').hidden = feed.length < 2;
  $('events').replaceChildren(...feed.slice(0, -1).reverse().map(({ body }) => node('li', body)));
}

function renderRecap(room, recap = []) {
  const show = room.phase === 'finished' && recap.length > 0;
  $('recap-panel').hidden = !show;
  const sig = show ? recap.map(({ id }) => id).join(',') : '';
  if (sig === recapSignature) return;
  recapSignature = sig;
  $('recap-list').replaceChildren(...recap.map(({ body }) => node('li', body)));
}

function renderControls(container, signature, children) {
  if (container.dataset.render === signature) return;
  const focus = document.activeElement;
  container.dataset.render = signature;
  container.replaceChildren(...children);
  if (focus?.id === 'pace' || focus?.id === 'vampires-select') {
    container.querySelector(`#${focus.id}`)?.focus({ preventScroll: true });
  }
  if (focus?.dataset.action) {
    const match = [...container.querySelectorAll('button')].find((button) =>
      button.dataset.action === focus.dataset.action && button.dataset.value === focus.dataset.value);
    match?.focus({ preventScroll: true });
  }
}

function targetControls(room, me, people, label) {
  const choices = targets(room, me, people);
  if (!choices.length) return [];
  const current = choices.find((person) => person.id === me.target);
  const poisonActive = room.phase === 'night' && me.role === 'healer' && !me.healerUsed && healerMode === 'poison';
  const statusText = current
    ? (me.targetMode === 'poison' ? `Zehir hedefi · ${current.name}` : `Seçimin · ${current.name}`)
    : (poisonActive ? 'Zehirleyeceğin oyuncuyu seç' : label);
  const statusEl = node('p', statusText, 'action-label');
  statusEl.setAttribute('role', 'status');

  const controls = [];
  if (room.phase === 'night' && me.role === 'healer' && !me.healerUsed) {
    const switcher = node('div', undefined, 'mode healer-mode');
    switcher.setAttribute('role', 'group');
    switcher.setAttribute('aria-label', 'Şifacı gece modu');
    const observeBtn = actionButton('Gözlemle', 'healer_mode', 'normal', '');
    observeBtn.setAttribute('aria-pressed', String(!poisonActive));
    const poisonBtn = actionButton('Zehirle (1 hak)', 'healer_mode', 'poison', '');
    poisonBtn.setAttribute('aria-pressed', String(poisonActive));
    switcher.append(observeBtn, poisonBtn);
    controls.push(switcher);
  }

  const list = node('div', undefined, 'target-list');
  const selectable = new Set(choices.map(({ id }) => id));
  const shown = room.phase === 'night' ? people.filter(({ alive }) => alive) : choices;
  for (const person of shown) {
    const value = poisonActive ? `poison:${person.id}` : person.id;
    const button = actionButton(person.name, 'target', value);
    button.disabled = !selectable.has(person.id);
    button.setAttribute('aria-pressed', person.id === me.target);
    list.append(button);
  }
  if (current && room.phase === 'vote') list.append(actionButton('Seçimi geri al', 'target', '', 'text-button'));
  controls.push(statusEl, list);
  return controls;
}

function renderPrivateRole() {
  if (!privateDialog.open || !state?.me.role) return;
  const { room, me, people } = state;
  const content = $('private-content');
  const role = roles[me.role];
  const player = people.find((person) => person.id === me.id);
  const art = node('div', undefined, 'role-art');
  art.dataset.role = role.art;
  art.dataset.team = role.team;
  art.append(node('p', role.teamLabel, 'eyebrow'), node('h3', role.title, 'role-name'));
  const children = [art, node('p', role.description, 'role-description')];

  if (me.vision) children.push(node('p', me.vision, 'role-note'));
  if (isVampireTeam(me.role)) {
    const allies = people.filter((person) => person.id !== me.id && person.alive && isVampireTeam(person.role));
    if (allies.length) children.push(node('p', 'Vampir ekibi · ' + allies.map(({ name }) => name).join(', '), 'role-note'));
  }
  if (me.role === 'hunter' && me.hunterMark) {
    const marked = people.find((person) => person.id === me.hunterMark);
    if (marked) {
      children.push(node('p', `Tetik hedefin · ${marked.name}${marked.alive ? '' : ' (elendi)'}`, 'role-note'));
    }
  }
  if (me.role === 'healer' && me.healerUsed) {
    children.push(node('p', 'Zehir hakkını bu maçta kullandın.', 'role-note'));
  }
  if (!player.alive) children.push(node('p', 'Elendin. Oyunu izlemeye devam edebilirsin.', 'role-note'));
  if (room.phase === 'night') children.push(...targetControls(room, me, people, 'Bir oyuncu seç'));
  renderControls(content, JSON.stringify([room.stage, me, people, healerMode]), children);
}

function buildLineupPreview(peopleCount, config) {
  const previewCount = Math.max(4, peopleCount);
  const lineup = computeLineup(previewCount, config);
  const box = node('div', undefined, 'lineup-box');
  const title = node('p', peopleCount < 4
    ? `4 kişilik dağılım önizlemesi`
    : `Bu maçtaki roller (${peopleCount} oyuncu)`, 'lineup-title');
  const pills = node('div', undefined, 'lineup-pills');
  for (const [key, qty] of Object.entries(lineup.counts)) {
    const pill = node('span', `${qty} ${roles[key].title}`, 'lineup-pill');
    pill.dataset.team = roles[key].team;
    pills.append(pill);
  }
  const flags = [];
  flags.push(config.revealOnDeath ? 'Elenen rolü açıklanır' : 'Elenen rolü gizli kalır');
  if (config.earlyVote) flags.push('Erken oylama açık');
  const meta = node('p', flags.join(' · '), 'lineup-meta');
  box.append(title, pills, meta);
  return box;
}

function buildLobbySettings(room, people) {
  const cfg = normalizeConfig(room.config);
  const n = Math.max(4, people.length);
  const wrap = node('div', undefined, 'lobby-config');

  const presetRow = node('div', undefined, 'preset-row');
  presetRow.setAttribute('role', 'group');
  presetRow.setAttribute('aria-label', 'Rol seti');
  for (const [key, preset] of Object.entries(PRESETS)) {
    const btn = actionButton(preset.label, 'preset', key, 'preset-btn');
    btn.setAttribute('aria-pressed', String(cfg.preset === key));
    presetRow.append(btn);
  }
  wrap.append(presetRow);

  const details = node('details', undefined, 'custom-config');
  details.open = customOpen || cfg.preset === 'custom';
  details.append(node('summary', 'Rolleri ve kuralları özelleştir'));

  const inner = node('div', undefined, 'custom-config-body');

  const vampRow = node('div', undefined, 'pace-setting');
  const vampLabel = node('label', 'Vampir sayısı');
  vampLabel.htmlFor = 'vampires-select';
  const vampSelect = node('select');
  vampSelect.id = 'vampires-select';
  const maxV = maxVampiresFor(n);
  const options = [['auto', `Otomatik (${n >= 11 ? 3 : n >= 7 ? 2 : 1})`]];
  for (let i = 1; i <= 3; i += 1) {
    options.push([String(i), `${i} Vampir${i > maxV ? ` (${i * 2 + 1}+ kişi)` : ''}`]);
  }
  for (const [val, label] of options) {
    const opt = node('option', label);
    opt.value = val;
    opt.selected = (cfg.vampires === null && val === 'auto') || String(cfg.vampires) === val;
    vampSelect.append(opt);
  }
  vampRow.append(vampLabel, vampSelect);
  inner.append(vampRow);

  const chipTitle = node('p', 'Özel roller (kişi sayısına göre devreye girer)', 'config-sub');
  const chips = node('div', undefined, 'role-chips');
  for (const key of CONFIGURABLE_ROLES) {
    const info = roles[key];
    const active = cfg.roles.includes(key);
    const unlocked = n >= info.minPlayers;
    const chip = actionButton(`${info.title} (${info.minPlayers}+)`, 'toggle_role', key, 'role-chip');
    chip.setAttribute('aria-pressed', String(active));
    chip.dataset.unlocked = String(unlocked);
    chips.append(chip);
  }
  inner.append(chipTitle, chips);

  const toggles = node('div', undefined, 'rule-toggles');
  const revealBtn = actionButton(
    `Elenenin rolü: ${cfg.revealOnDeath ? 'Açıklanır' : 'Gizli'}`,
    'toggle_rule',
    'revealOnDeath',
    'rule-toggle',
  );
  revealBtn.setAttribute('aria-pressed', String(cfg.revealOnDeath));
  const earlyBtn = actionButton(
    `Erken oylama: ${cfg.earlyVote ? 'Açık' : 'Kapalı'}`,
    'toggle_rule',
    'earlyVote',
    'rule-toggle',
  );
  earlyBtn.setAttribute('aria-pressed', String(cfg.earlyVote));
  toggles.append(revealBtn, earlyBtn);
  inner.append(toggles);

  details.append(inner);
  wrap.append(details);
  return wrap;
}

function renderRole(room, me, people) {
  const player = people.find((person) => person.id === me.id);
  const isHost = room.host === me.id;
  const cfg = normalizeConfig(room.config);
  const nodes = [];

  if (room.phase === 'lobby') {
    const ready = people.filter((person) => person.ready).length;
    const heading = node('h2', 'Hazırlık');
    const count = node('span', `${ready}/${people.length} hazır`, 'ready-count');
    const row = node('div', undefined, 'panel-title');
    row.append(heading, count);
    nodes.push(row);

    nodes.push(buildLineupPreview(people.length, cfg));

    if (isHost) {
      nodes.push(buildLobbySettings(room, people));
      const pace = node('select');
      pace.id = 'pace';
      for (const [seconds, label] of [[45, '45 sn'], [75, '75 sn'], [120, '120 sn']]) {
        const option = node('option', label);
        option.value = seconds;
        option.selected = room.pace === seconds;
        pace.append(option);
      }
      const label = node('label', 'Gündüz süresi');
      label.htmlFor = 'pace';
      const setting = node('div', undefined, 'pace-setting');
      setting.append(label, pace);
      const start = actionButton('Oyunu başlat', 'start', '', 'primary');
      start.disabled = people.length < 4 || ready !== people.length;
      nodes.push(setting, start);
      if (start.disabled) {
        nodes.push(node('p', people.length < 4 ? 'En az 4 oyuncu gerekli.' : 'Herkesin hazır olmasını bekle.', 'panel-hint'));
      }
    } else {
      nodes.push(actionButton(player.ready ? 'Hazır değilim' : 'Hazırım', 'ready', '', 'primary'));
      nodes.push(node('p', 'Kurucu rol ayarlarını seçip herkes hazır olunca oyunu başlatır.', 'panel-hint'));
    }
  } else if (room.phase === 'finished') {
    nodes.push(node('h2', 'Roller açıklandı'));
    if (isHost) nodes.push(actionButton('Yeni tur aç', 'reset', '', 'primary'));
  } else {
    const open = actionButton(
      room.phase === 'night' ? 'Gizli kartı aç' : 'Rol kartını aç',
      'private',
      '',
      room.phase === 'night' ? 'primary' : 'secondary',
    );
    open.setAttribute('aria-haspopup', 'dialog');
    if (room.phase === 'night') {
      nodes.push(node('h2', 'Gece seçimi'), open);
      nodes.push(node('p', player.alive && me.target ? 'Seçimin alındı.' : 'Herkes telefonundan bir oyuncu seçer.', 'panel-hint'));
    } else if (room.phase === 'vote') {
      nodes.push(node('h2', 'Kasabadan kimi süreceksin?'), ...targetControls(room, me, people, 'Oyunu seç'), open);
    } else {
      nodes.push(node('h2', 'Tartışma'), node('p', 'Yüz yüze tartışın. Süre bitince gizli oylama açılır.', 'panel-hint'));
      if (cfg.earlyVote && player.alive) {
        const skipLabel = me.skipVote
          ? `Oylama isteğini geri al (${room.skipCount}/${room.skipNeeded})`
          : `Oylamaya geç (${room.skipCount}/${room.skipNeeded})`;
        const skipBtn = actionButton(skipLabel, 'skip_day', '', me.skipVote ? 'secondary' : 'primary');
        nodes.push(skipBtn);
      }
      if (cfg.earlyVote && isHost) {
        nodes.push(actionButton('Tartışmayı şimdi bitir', 'force_vote', '', 'text-button full-width'));
      }
      nodes.push(open);
    }
    if (!player.alive) nodes.push(node('p', 'Elendin. Oyunu izleyebilirsin.', 'panel-hint'));
  }
  renderControls(
    $('role-content'),
    JSON.stringify([room.phase, room.stage, isHost, room.pace, cfg, room.skipCount, room.skipNeeded, me, people, customOpen]),
    nodes,
  );
  renderPrivateRole();
}

function status() {
  return $(privateDialog.open ? 'private-status' : 'room-status');
}

function updateClock() {
  if (!state?.room.deadline) return;
  const remaining = Math.max(0, Math.ceil((Date.parse(state.room.deadline) - Date.now() - clockOffset) / 1000));
  $('clock').textContent = `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
  if (remaining === 0 && Date.now() - lastSync > 1400) void sync();
}

function display(snapshot) {
  const { room, me, people } = snapshot;
  const previous = state?.room;
  const isNewRoom = previous?.code !== room.code;
  const phaseChanged = !isNewRoom && previous?.phase !== room.phase;
  if ((isNewRoom || previous.stage !== room.stage) && privateDialog.open) privateDialog.close();
  if (isNewRoom || previous?.stage !== room.stage) healerMode = 'normal';
  state = snapshot;
  clockOffset = Date.parse(room.now) - Date.now();
  $('home').hidden = true;
  $('room').hidden = false;
  $('leave').hidden = false;
  $('room').dataset.phase = room.phase;
  if (previous?.phase !== room.phase) {
    $('phase-track').hidden = room.phase === 'lobby' || room.phase === 'finished';
    for (const step of $('phase-track').children) {
      if (step.dataset.step === room.phase) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    }
    if (phaseChanged && ['night', 'day', 'vote', 'finished'].includes(room.phase)) {
      playCue(room.phase);
    }
  }
  $('room-code').textContent = room.code;
  $('room-label').hidden = !room.round;
  $('room-label').textContent = `${room.round}. tur`;
  $('phase-title').textContent = room.phase === 'finished' ? (outcomes[room.winner] ?? 'Oyun bitti') : headings[room.phase];
  $('timer').hidden = !room.deadline;
  if (snapshot.notice) status().textContent = snapshot.notice;
  renderRoster(room, me, people);
  renderEvents(snapshot.feed);
  renderRecap(room, snapshot.recap);
  renderRole(room, me, people);
  if (guideDialog.open) renderGuide(guideDialog, guideDialog.dataset.tab, state);
  updateClock();
  if (isNewRoom) {
    localStorage.setItem('kg-room', room.code);
    history.replaceState(null, '', urlWithRoom(room.code));
    $('phase-title').focus({ preventScroll: true });
    window.scrollTo(0, 0);
    unsubscribe?.();
    showConnection(false, 'Bağlanıyor…');
    unsubscribe = watchRoom(room.code, () => void sync(true), (connStatus) => {
      if (state?.room.code !== room.code) return;
      showConnection(connStatus === 'SUBSCRIBED', connStatus === 'SUBSCRIBED' ? 'Canlı' : 'Düzenli yenileme');
      if (connStatus === 'SUBSCRIBED') void sync(true);
    });
  }
}

function showConnection(connected, label) {
  live = connected;
  $('live').textContent = label;
  $('live').dataset.live = connected;
}

function sync(event = false) {
  if (!state) return;
  if (runningSync || commandPending) {
    syncAgain ||= event;
    return;
  }
  const { code } = state.room;
  lastSync = Date.now();
  runningSync = play('sync', code).then((snapshot) => {
    if (state?.room.code === code) display(snapshot);
    if ($('live').textContent === 'Yeniden bağlanıyor…') showConnection(false, 'Düzenli yenileme');
  }).catch((error) => {
    if (error?.business) {
      goHome(error.message);
      return;
    }
    showConnection(false, 'Yeniden bağlanıyor…');
  }).finally(() => {
    runningSync = undefined;
    if (syncAgain) {
      syncAgain = false;
      void sync(true);
    }
  });
  return runningSync;
}

function goHome(reason = '') {
  const code = state?.room.code ?? '';
  state = undefined;
  unsubscribe?.();
  unsubscribe = undefined;
  if (privateDialog.open) privateDialog.close();
  if (qrDialog.open) qrDialog.close();
  $('room').hidden = true;
  $('home').hidden = false;
  $('leave').hidden = true;
  $('room-status').textContent = '';
  $('journal').open = false;
  renderEvents([]);
  renderRecap({ phase: 'lobby' }, []);
  localStorage.removeItem('kg-room');
  history.replaceState(null, '', urlWithRoom(''));
  setMode('join');
  if (code) $('join-code').value = code;
  if (reason) $('entry-status').textContent = reason;
  $('nickname').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

async function command(action, value = '') {
  if (!state || commandPending) return false;
  commandPending = true;
  const { code, stage } = state.room;
  status().textContent = '';
  try {
    await runningSync;
    const snapshot = await play(action, code, value, stage);
    if (snapshot.room) display(snapshot);
    else if (action === 'leave') goHome();
    return !snapshot.notice;
  } catch (error) {
    status().textContent = error.message;
    return false;
  } finally {
    commandPending = false;
    if (syncAgain) {
      syncAgain = false;
      void sync();
    }
  }
}

function sendConfig(nextConfig) {
  return command('config', JSON.stringify(normalizeConfig(nextConfig)));
}

$('entry-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (entryBusy) return;
  const name = $('nickname').value.trim();
  const code = $('join-code').value.trim().toUpperCase();
  if (name.length < 2 || (mode === 'join' && !validCode(code))) {
    $('entry-status').textContent = 'Takma adını ve gerekiyorsa altı karakterli oda kodunu kontrol et.';
    return;
  }
  entryBusy = true;
  const action = mode;
  $('entry-submit').disabled = true;
  $('entry-status').textContent = 'Kasabaya bağlanılıyor…';
  try {
    await ensureSession();
    const snapshot = await play(action, action === 'join' ? code : '', name);
    localStorage.setItem('kg-name', name);
    $('entry-status').textContent = '';
    display(snapshot);
  } catch (error) {
    $('entry-status').textContent = error.message;
  } finally {
    $('entry-submit').disabled = false;
    entryBusy = false;
  }
});

async function handleAction(event) {
  const button = event.target.closest('button[data-action]');
  if (!button || !state) return;
  const { action, value } = button.dataset;

  if (action === 'private') {
    $('private-status').textContent = '';
    privateDialog.showModal();
    renderPrivateRole();
    return;
  }
  if (action === 'healer_mode') {
    healerMode = value === 'poison' ? 'poison' : 'normal';
    renderPrivateRole();
    return;
  }
  if (action === 'preset') {
    const preset = PRESETS[value];
    if (!preset) return;
    const current = normalizeConfig(state.room.config);
    await sendConfig({
      ...current,
      preset: value,
      vampires: null,
      roles: [...preset.roles],
    });
    return;
  }
  if (action === 'toggle_role') {
    const current = normalizeConfig(state.room.config);
    const has = current.roles.includes(value);
    const nextRoles = has ? current.roles.filter((r) => r !== value) : [...current.roles, value];
    customOpen = true;
    await sendConfig({ ...current, preset: 'custom', roles: nextRoles });
    return;
  }
  if (action === 'toggle_rule') {
    const current = normalizeConfig(state.room.config);
    customOpen = true;
    await sendConfig({ ...current, [value]: !current[value] });
    return;
  }

  const closeAfterTarget = privateDialog.open && action === 'target' && state?.room.phase === 'night';
  if (await command(action, value) && closeAfterTarget && privateDialog.open) privateDialog.close();
}

$('role-content').addEventListener('click', handleAction);
$('private-content').addEventListener('click', handleAction);
$('players').addEventListener('click', handleAction);
$('role-content').addEventListener('toggle', (event) => {
  if (event.target.classList?.contains('custom-config')) customOpen = event.target.open;
}, true);
privateDialog.addEventListener('close', () => {
  if (privateDialog.open) return;
  $('private-content').replaceChildren();
  delete $('private-content').dataset.render;
  $('private-status').textContent = '';
  const opener = $('role-content').querySelector('[data-action="private"]');
  if (opener && document.activeElement === document.body) opener.focus({ preventScroll: true });
});
$('role-content').addEventListener('change', (event) => {
  if (event.target.id === 'pace') void command('pace', event.target.value);
  if (event.target.id === 'vampires-select' && state) {
    const current = normalizeConfig(state.room.config);
    const v = event.target.value === 'auto' ? null : Number(event.target.value);
    customOpen = true;
    void sendConfig({ ...current, preset: 'custom', vampires: v });
  }
});

async function copyInvite() {
  if (!state) return;
  try {
    await navigator.clipboard.writeText(inviteLink(state.room.code));
    $('room-status').textContent = 'Davet bağlantısı kopyalandı.';
  } catch {
    $('room-status').textContent = `Oda kodu · ${state.room.code}`;
  }
}

$('invite').addEventListener('click', copyInvite);
$('qr-copy').addEventListener('click', async () => {
  await copyInvite();
  qrDialog.close();
});
$('leave').addEventListener('click', () => void command('leave'));

const linkCode = new URL(location.href).searchParams.get('oda')?.toUpperCase();
const savedRoom = localStorage.getItem('kg-room');
$('nickname').value = localStorage.getItem('kg-name') ?? '';
if (linkCode && validCode(linkCode)) {
  setMode('join');
  $('join-code').value = linkCode;
}
if (!configured) {
  $('entry-submit').disabled = true;
  $('entry-status').textContent = 'Canlı odalar, oyun sunucusu bağlandığında açılacak.';
} else if (savedRoom && validCode(savedRoom) && (!linkCode || linkCode === savedRoom)) {
  entryBusy = true;
  $('entry-submit').disabled = true;
  (async () => {
    try {
      await ensureSession();
      display(await play('sync', savedRoom));
    } catch (error) {
      setMode('join');
      $('join-code').value = savedRoom;
      $('entry-status').textContent = error.message;
    } finally {
      $('entry-submit').disabled = false;
      entryBusy = false;
    }
  })();
}

setInterval(() => {
  updateClock();
  const interval = live ? (state?.room.phase === 'lobby' ? 5000 : 28000) : 3200;
  if (state && Date.now() - lastSync > interval) void sync();
}, 350);
document.addEventListener('visibilitychange', () => {
  if (document.hidden && privateDialog.open) privateDialog.close();
  if (!document.hidden) void sync();
});
