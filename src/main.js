import './style.css';
import { configured, ensureSession, play, watchRoom } from './game-api.js';
import { roles, targets, validCode } from './rules.js';

const $ = (id) => document.getElementById(id);
const privateDialog = $('private-role');
const headings = { lobby: 'Bekleme odası', night: 'Gece çöktü', day: 'Şafak söktü', vote: 'Meydan oylaması' };
const outcomes = { village: 'Köylüler kazandı', vampire: 'Vampirler kazandı', draw: 'Oyun berabere' };
const byMode = [...document.querySelectorAll('[data-mode]')];
let mode = 'create';
let state;
let eventSignature;
let unsubscribe;
let live = false;
let clockOffset = 0;
let lastSync = 0;
let commandPending = false;
let runningSync;
let syncAgain = false;
let entryBusy = false;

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

function openGuide(kind) {
  $('guide-title').textContent = kind === 'roles' ? 'Kasabanın rolleri' : 'Nasıl oynanır?';
  const items = kind === 'roles'
    ? Object.values(roles).map(({ title, description }) => [title, description])
    : [
        ['Odaya toplan', 'Oda kodunu arkadaşlarına gönder. 4–12 oyuncu hazır olduğunda kurucu oyunu başlatır.'],
        ['Gece', 'Herkes gizli kartından bir oyuncu seçer. Vampirler hedef belirler, Kâhin taraf araştırır, Bekçi korur. Köylünün seçimi sonucu etkilemez.'],
        ['Gündüz', 'Tartışmayı yüz yüze yapın. Süre dolunca yaşayan herkes telefonundan gizli oy verir. En çok oyu tek başına alan elenir.'],
        ['Zafer', 'Bütün vampirler elenirse köy kazanır. Vampirler yaşayan köylülerle eşit sayıya ulaşırsa kazanır. 12 turun sonunda oyun berabere bitebilir.'],
      ];
  $('guide-content').replaceChildren(...items.map(([title, description]) => {
    const paragraph = node('p');
    paragraph.append(node('strong', title + ' · '), document.createTextNode(description));
    return paragraph;
  }));
  $('guide').showModal();
}

document.querySelectorAll('[data-guide]').forEach((button) => {
  button.addEventListener('click', () => openGuide(button.dataset.guide));
});
byMode.forEach((button) => button.addEventListener('click', () => setMode(button.dataset.mode)));

function urlWithRoom(code) {
  const url = new URL(location.href);
  url.hash = '';
  if (code) url.searchParams.set('oda', code);
  else url.searchParams.delete('oda');
  return url.href;
}

function renderRoster(room, me, people) {
  $('seat-count').textContent = room.phase === 'lobby' ? `${people.length} / 12` : `${people.filter((p) => p.alive).length} yaşayan`;
  $('players').replaceChildren(...people.map((person) => {
    const item = node('li');
    item.dataset.alive = person.alive;
    item.dataset.self = person.id === me.id;
    const avatar = node('span', person.name.slice(0, 1).toLocaleUpperCase('tr'), 'avatar');
    avatar.setAttribute('aria-hidden', 'true');
    const copy = node('div');
    const flags = [];
    if (person.id === room.host) flags.push('Kurucu');
    if (person.id === me.id) flags.push('Sen');
    if (room.phase === 'lobby') flags.push(person.ready ? 'Hazır' : 'Bekliyor');
    else {
      if (!person.alive) flags.push('Elendi');
      if (room.phase === 'finished' && person.role) flags.push(roles[person.role].title);
    }
    copy.append(node('span', person.name, 'player-name'),
      node('span', flags.join(' · '), `player-tag ${person.alive ? (room.phase === 'lobby' && person.ready ? 'ready' : '') : 'dead'}`));
    item.append(avatar, copy);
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

function renderControls(container, signature, children) {
  if (container.dataset.render === signature) return;
  const focus = document.activeElement;
  container.dataset.render = signature;
  container.replaceChildren(...children);
  if (focus?.id === 'pace') container.querySelector('#pace')?.focus({ preventScroll: true });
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
  const status = node('p', current ? `Seçimin · ${current.name}` : label, 'action-label');
  status.setAttribute('role', 'status');
  const list = node('div', undefined, 'target-list');
  const selectable = new Set(choices.map(({ id }) => id));
  const shown = room.phase === 'night' ? people.filter(({ alive }) => alive) : choices;
  for (const person of shown) {
    const button = actionButton(person.name, 'target', person.id);
    button.disabled = !selectable.has(person.id);
    button.setAttribute('aria-pressed', person.id === me.target);
    list.append(button);
  }
  if (current && room.phase === 'vote') list.append(actionButton('Seçimi geri al', 'target', '', 'text-button'));
  return [status, list];
}

function renderPrivateRole() {
  if (!privateDialog.open || !state?.me.role) return;
  const { room, me, people } = state;
  const content = $('private-content');
  const role = roles[me.role];
  const player = people.find((person) => person.id === me.id);
  const art = node('div', undefined, 'role-art');
  art.dataset.role = me.role;
  art.append(node('p', me.role === 'vampire' ? 'Vampir tarafı' : 'Köy tarafı', 'eyebrow'),
    node('h3', role.title, 'role-name'));
  const children = [art, node('p', role.description, 'role-description')];
  if (me.vision) children.push(node('p', me.vision, 'role-note'));
  if (me.role === 'vampire') {
    const allies = people.filter((person) => person.id !== me.id && person.alive && person.role === 'vampire');
    if (allies.length) children.push(node('p', 'Vampirler · ' + allies.map(({ name }) => name).join(', '), 'role-note'));
  }
  if (!player.alive) children.push(node('p', 'Elendin. Oyunu izlemeye devam edebilirsin.', 'role-note'));
  if (room.phase === 'night') children.push(...targetControls(room, me, people, 'Bir oyuncu seç'));
  renderControls(content, JSON.stringify([room.stage, me, people]), children);
}

function renderRole(room, me, people) {
  const player = people.find((person) => person.id === me.id);
  const isHost = room.host === me.id;
  const nodes = [];
  if (room.phase === 'lobby') {
    const ready = people.filter((person) => person.ready).length;
    const heading = node('h2', 'Hazırlık');
    const count = node('span', `${ready}/${people.length} hazır`, 'ready-count');
    const row = node('div', undefined, 'panel-title');
    row.append(heading, count);
    nodes.push(row);
    if (isHost) {
      const pace = node('select');
      pace.id = 'pace';
      for (const [seconds, label] of [[45,'45 sn'],[75,'75 sn'],[120,'120 sn']]) {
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
      if (start.disabled) nodes.push(node('p', people.length < 4 ? 'En az 4 oyuncu gerekli.' : 'Herkesin hazır olmasını bekle.', 'panel-hint'));
    } else nodes.push(actionButton(player.ready ? 'Hazır değilim' : 'Hazırım', 'ready', '', 'primary'));
  } else if (room.phase === 'finished') {
    nodes.push(node('h2', 'Roller açıklandı'));
    if (isHost) nodes.push(actionButton('Yeni tur aç', 'reset', '', 'primary'));
  } else {
    const open = actionButton(room.phase === 'night' ? 'Gizli kartı aç' : 'Rol kartını aç', 'private', '',
      room.phase === 'night' ? 'primary' : 'secondary');
    open.setAttribute('aria-haspopup', 'dialog');
    if (room.phase === 'night') {
      nodes.push(node('h2', 'Gece seçimi'), open);
      nodes.push(node('p', player.alive && me.target ? 'Seçimin alındı.' : 'Herkes telefonundan bir oyuncu seçer.', 'panel-hint'));
    } else if (room.phase === 'vote') {
      nodes.push(node('h2', 'Kasabadan kimi süreceksin?'), ...targetControls(room, me, people, 'Oyunu seç'), open);
    } else {
      nodes.push(node('h2', 'Tartışma'), node('p', 'Süre bitince gizli oylama açılır.', 'panel-hint'), open);
    }
    if (!player.alive) nodes.push(node('p', 'Elendin. Oyunu izleyebilirsin.', 'panel-hint'));
  }
  renderControls($('role-content'), JSON.stringify([room.phase, isHost, room.pace, me, people]), nodes);
  renderPrivateRole();
}

function status() {
  return $(privateDialog.open ? 'private-status' : 'room-status');
}

function updateClock() {
  if (!state?.room.deadline) return;
  const remaining = Math.max(0, Math.ceil((Date.parse(state.room.deadline) - Date.now() - clockOffset) / 1000));
  $('clock').textContent = `${String(Math.floor(remaining / 60)).padStart(2,'0')}:${String(remaining % 60).padStart(2,'0')}`;
  if (remaining === 0 && Date.now() - lastSync > 1400) void sync();
}

function display(snapshot) {
  const { room, me, people } = snapshot;
  const previous = state?.room;
  const isNewRoom = previous?.code !== room.code;
  if ((isNewRoom || previous.stage !== room.stage) && privateDialog.open) privateDialog.close();
  state = snapshot;
  clockOffset = Date.parse(room.now) - Date.now();
  $('home').hidden = true;
  $('room').hidden = false;
  $('leave').hidden = false;
  $('guide-open').hidden = true;
  $('room').dataset.phase = room.phase;
  if (previous?.phase !== room.phase) {
    $('phase-track').hidden = room.phase === 'lobby' || room.phase === 'finished';
    for (const step of $('phase-track').children) {
      if (step.dataset.step === room.phase) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    }
  }
  $('room-code').textContent = room.code;
  $('room-label').hidden = !room.round;
  $('room-label').textContent = `${room.round}. tur`;
  $('phase-title').textContent = room.phase === 'finished' ? outcomes[room.winner] : headings[room.phase];
  $('timer').hidden = !room.deadline;
  if (snapshot.notice) status().textContent = snapshot.notice;
  renderRoster(room, me, people);
  renderEvents(snapshot.feed);
  renderRole(room, me, people);
  updateClock();
  if (isNewRoom) {
    localStorage.setItem('kg-room', room.code);
    history.replaceState(null, '', urlWithRoom(room.code));
    $('phase-title').focus({ preventScroll: true });
    window.scrollTo(0, 0);
    unsubscribe?.();
    showConnection(false, 'Bağlanıyor…');
    unsubscribe = watchRoom(room.code, () => void sync(true), (status) => {
      if (state?.room.code !== room.code) return;
      showConnection(status === 'SUBSCRIBED', status === 'SUBSCRIBED' ? 'Canlı' : 'Düzenli yenileme');
      if (status === 'SUBSCRIBED') void sync(true);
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
  }).catch(() => {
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

function goHome() {
  const code = state.room.code;
  state = undefined;
  unsubscribe?.();
  unsubscribe = undefined;
  $('room').hidden = true;
  $('home').hidden = false;
  $('leave').hidden = true;
  $('guide-open').hidden = false;
  $('room-status').textContent = '';
  $('journal').open = false;
  renderEvents([]);
  localStorage.removeItem('kg-room');
  history.replaceState(null, '', urlWithRoom(''));
  setMode('join');
  $('join-code').value = code;
  $('nickname').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

async function command(action, value = '') {
  if (!state || commandPending) return false;
  commandPending = true;
  const { code, stage } = state.room;
  status().textContent = '';
  try {
    // Let the older snapshot render first, so an in-flight refresh cannot overwrite a command.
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
  if (!button) return;
  if (button.dataset.action === 'private') {
    $('private-status').textContent = '';
    privateDialog.showModal();
    renderPrivateRole();
    return;
  }
  const closeAfterTarget = privateDialog.open && button.dataset.action === 'target' && state?.room.phase === 'night';
  if (await command(button.dataset.action, button.dataset.value) && closeAfterTarget && privateDialog.open) privateDialog.close();
}

$('role-content').addEventListener('click', handleAction);
$('private-content').addEventListener('click', handleAction);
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
});
$('invite').addEventListener('click', async () => {
  if (!state) return;
  try {
    await navigator.clipboard.writeText(urlWithRoom(state.room.code));
    $('room-status').textContent = 'Davet bağlantısı kopyalandı.';
  } catch {
    $('room-status').textContent = `Oda kodu · ${state.room.code}`;
  }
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
  if (state && Date.now() - lastSync > (live ? 28000 : 3200)) void sync();
}, 350);
document.addEventListener('visibilitychange', () => {
  if (document.hidden && privateDialog.open) privateDialog.close();
  if (!document.hidden) void sync();
});
