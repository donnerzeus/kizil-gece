import './style.css';
import { configured, ensureSession, play, watchRoom } from './game-api.js';
import { chatChannel, roles, targets, validCode } from './rules.js';

const $ = (id) => document.getElementById(id);
const channelTitles = { log: 'Oyun defteri', public: 'Meydan', vampire: 'Vampir fısıltısı', ghost: 'Hayaletler' };
const headings = { lobby: 'Bekleme odası', night: 'Gece çöktü', day: 'Şafak söktü', vote: 'Meydan oylaması' };
const details = {
  lobby: 'Davet bağlantısını arkadaşlarına gönder. Herkes hazır olduğunda oyun başlasın.',
  night: 'Gece hamleleri gizli. Şafakla birlikte kasaba ne olduğunu öğrenecek.',
  day: 'Herkesin hikâyesini dinle. Süre dolunca meydan oylaması açılacak.',
  vote: 'En çok oyu tek başına alan kişi kasabadan sürülür. Beraberlikte kimse elenmez.',
};
const outcomes = { village: 'Köylüler kazandı', vampire: 'Vampirler kazandı', draw: 'Oyun berabere' };
const byMode = [...document.querySelectorAll('[data-mode]')];
let mode = 'create';
let state;
let feedKey;
let displayedFeed = [];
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
        ['Gece', 'Vampirler oy çokluğuyla tek hedef seçer. Kâhin taraf araştırır. Beş veya daha çok oyuncu varsa Bekçi bir kişiyi korur.'],
        ['Gündüz', 'Yaşayanlar aynı meydanda konuşur. Tartışma bitince herkes gizli oyunu verir. En çok oyu tek başına alan elenir.'],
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
    const avatar = node('span', person.name.slice(0, 1).toLocaleUpperCase('tr'), 'avatar');
    avatar.setAttribute('aria-hidden', 'true');
    const copy = node('div');
    const flags = [];
    if (person.id === room.host) flags.push('Kurucu');
    if (person.id === me.id) flags.push('Sen');
    if (room.phase === 'lobby') flags.push(person.ready ? 'Hazır' : 'Bekliyor');
    else {
      if (!person.alive) flags.push('Elendi');
      if (person.role) flags.push(roles[person.role].title);
    }
    copy.append(node('span', person.name, 'player-name'),
      node('span', flags.join(' · '), `player-tag ${person.alive ? (room.phase === 'lobby' && person.ready ? 'ready' : '') : 'dead'}`));
    item.append(avatar, copy);
    return item;
  }));
}

function renderFeed() {
  const { room, people, me, feed } = state;
  const player = people.find((person) => person.id === me.id);
  const writer = chatChannel(room, player);
  const tabs = ['log', 'public'];
  if (writer === 'vampire' || (player.alive && player.role === 'vampire')) tabs.push('vampire');
  if (!player.alive) tabs.push('ghost');
  if (!tabs.includes(feedKey)) feedKey = writer ?? 'log';
  $('square-title').textContent = channelTitles[feedKey] === 'Meydan' ? 'Kasaba meydanı' : channelTitles[feedKey];
  const focusedTab = document.activeElement?.dataset.channel;
  $('feed-tabs').replaceChildren(...tabs.map((key) => {
    const button = node('button', channelTitles[key]);
    button.dataset.channel = key;
    button.type = 'button';
    button.setAttribute('aria-pressed', key === feedKey);
    return button;
  }));
  if (focusedTab) $('feed-tabs').querySelector(`[data-channel="${focusedTab}"]`)?.focus({ preventScroll: true });
  const list = $('feed');
  const lines = feed.filter((message) => message.channel === feedKey);
  const previous = displayedFeed;
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 32;
  const sameChannel = list.dataset.channel === feedKey;
  const messagesChanged = !sameChannel || previous.length !== lines.length || previous.some((id, i) => id !== lines[i]?.id);
  if (messagesChanged) {
    const renderLine = (message) => {
      const item = node('li', undefined, message.author ? '' : 'event');
      if (message.author) item.append(node('strong', message.author));
      item.append(document.createTextNode(message.body));
      return item;
    };
    if (!lines.length) list.replaceChildren(node('li', 'Burada henüz bir şey yok.'));
    else if (sameChannel && previous.length && previous.every((id, i) => id === lines[i]?.id)) {
      list.append(...lines.slice(previous.length).map(renderLine));
    } else list.replaceChildren(...lines.map(renderLine));
    list.dataset.channel = feedKey;
    displayedFeed = lines.map((line) => line.id);
    if (!sameChannel || atBottom) list.scrollTop = list.scrollHeight;
  }
  $('chat').hidden = writer !== feedKey;
  $('chat-closed').hidden = writer === feedKey;
  $('chat-closed').textContent = writer
    ? `Yazmak için ${channelTitles[writer]} sekmesine geç.`
    : 'Meydan gece boyunca sessiz.';
}

function renderRole(room, me, people) {
  const content = $('role-content');
  const focus = document.activeElement;
  const player = people.find((person) => person.id === me.id);
  const isHost = room.host === me.id;
  const nodes = [];
  if (room.phase === 'lobby') {
    const ready = people.filter((person) => person.ready).length;
    nodes.push(node('p', `${ready} / ${people.length} oyuncu hazır. Başlamak için en az 4 oyuncu gerekir.`));
    if (isHost) {
      const pace = node('select');
      pace.id = 'pace';
      for (const [seconds, label] of [[45,'Hızlı · 45 sn'],[75,'Normal · 75 sn'],[120,'Uzun · 120 sn']]) {
        const option = node('option', label);
        option.value = seconds;
        option.selected = room.pace === seconds;
        pace.append(option);
      }
      const label = node('label', 'Gündüz tartışma süresi');
      label.htmlFor = 'pace';
      const start = actionButton('Oyunu başlat', 'start', '', 'primary');
      start.disabled = people.length < 4 || ready !== people.length;
      const setting = node('div');
      setting.append(label, pace);
      nodes.push(setting, start);
    } else nodes.push(actionButton(player.ready ? 'Hazır değilim' : 'Hazırım', 'ready', '', 'primary'));
  } else if (room.phase === 'finished') {
    nodes.push(node('h3', 'Roller açıklandı', 'role-name'));
    nodes.push(node('p', 'Oyuncu listesinden herkesin rolünü görebilirsin.'));
    if (isHost) nodes.push(actionButton('Yeni tur aç', 'reset', '', 'primary'));
  } else {
    const role = roles[me.role];
    nodes.push(node('h3', role.title, 'role-name'), node('p', role.description));
    if (me.vision) nodes.push(node('p', me.vision, 'role-note'));
    if (!player.alive) nodes.push(node('p', 'Elendin. Oyunu izle veya Hayaletler sekmesinde konuş.', 'role-note'));
    const choices = targets(room, me, people);
    if (choices.length) {
      const current = choices.find((person) => person.id === me.target);
      nodes.push(node('p', current ? `Seçimin · ${current.name}` : room.phase === 'vote' ? 'Oyun kime?' : role.action, 'role-note'));
      const list = node('div', undefined, 'target-list');
      for (const person of choices) {
        const button = actionButton(person.name, 'target', person.id);
        button.setAttribute('aria-pressed', person.id === me.target);
        list.append(button);
      }
      if (current) list.append(actionButton('Seçimi geri al', 'target'));
      nodes.push(list);
    }
  }
  const signature = JSON.stringify([room.phase, isHost, room.pace, me, people]);
  if (content.dataset.render === signature) return;
  content.dataset.render = signature;
  content.replaceChildren(...nodes);
  if (focus?.id === 'pace') $('pace')?.focus({ preventScroll: true });
  if (focus?.dataset.action) {
    const match = [...content.querySelectorAll('button')].find((button) =>
      button.dataset.action === focus.dataset.action && button.dataset.value === focus.dataset.value);
    match?.focus({ preventScroll: true });
  }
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
  const myPlayer = people.find((person) => person.id === me.id);
  if (isNewRoom || previous.stage !== room.stage || (myPlayer.alive === false && state.people.find((person) => person.id === me.id).alive)) {
    feedKey = chatChannel(room, myPlayer) ?? 'log';
  }
  state = snapshot;
  clockOffset = Date.parse(room.now) - Date.now();
  $('home').hidden = true;
  $('akis').hidden = true;
  $('room').hidden = false;
  $('room').dataset.phase = room.phase;
  if (previous?.phase !== room.phase) {
    $('phase-track').hidden = room.phase === 'lobby' || room.phase === 'finished';
    for (const step of $('phase-track').children) {
      if (step.dataset.step === room.phase) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    }
  }
  $('room-label').textContent = `ODA ${room.code}${room.round ? ` · TUR ${room.round}` : ''}`;
  $('phase-title').textContent = room.phase === 'finished' ? outcomes[room.winner] : headings[room.phase];
  $('phase-detail').textContent = room.phase === 'finished' ? 'Oyun sona erdi. Herkesin rolü artık açık.' : details[room.phase];
  $('timer').hidden = !room.deadline;
  if (snapshot.notice) $('room-status').textContent = snapshot.notice;
  renderRoster(room, me, people);
  renderFeed();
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
  $('akis').hidden = false;
  $('room-status').textContent = '';
  $('message').value = '';
  $('feed').replaceChildren();
  delete $('feed').dataset.channel;
  displayedFeed = [];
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
  $('room-status').textContent = '';
  try {
    // Let the older snapshot render first, so an in-flight refresh cannot overwrite a command.
    await runningSync;
    const snapshot = await play(action, code, value, stage);
    if (snapshot.room) display(snapshot);
    else if (action === 'leave') goHome();
    return !snapshot.notice;
  } catch (error) {
    $('room-status').textContent = error.message;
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

$('role-content').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (button) void command(button.dataset.action, button.dataset.value);
});
$('role-content').addEventListener('change', (event) => {
  if (event.target.id === 'pace') void command('pace', event.target.value);
});
$('feed-tabs').addEventListener('click', (event) => {
  if (!event.target.dataset.channel) return;
  feedKey = event.target.dataset.channel;
  renderFeed();
});
$('chat').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('message');
  const message = input.value;
  if (message.trim() && await command('chat', message) && input.value === message) input.value = '';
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
  if (!document.hidden) void sync();
});
