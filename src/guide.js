import { computeLineup, PRESETS, roles } from './rules.js';

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function renderRulesTab() {
  const frag = document.createDocumentFragment();
  const steps = [
    ['1. Odaya Toplan', 'Oda kurucu 6 karakterli kodu paylaşır veya QR kodu gösterir. 4–12 kişi hazır olduğunda oyun başlar.'],
    ['2. Gece & Gizli Kart', 'Gece yaşayan herkes gizli kartını açar ve bir oyuncuya dokunur; kart otomatik kapanır. Ortak sayaç bitmeden gece sonlanmaz.'],
    ['3. Gündüz Tartışma', 'Herkes aynı odada yüz yüze tartışır. Tartışma erken biterse çoğunluk veya kurucu oylamaya erken geçebilir.'],
    ['4. Meydan Oylaması & Zafer', 'Gizli oylamada en çok oyu tek başına alan elenir; eşitlikte kimse elenmez. Tüm vampirler elenirse Köy, vampirler diğerleriyle eşitlenirse Vampirler kazanır. Soytarı oylamayla elenirse tek başına kazanır.'],
  ];
  for (const [title, body] of steps) {
    const card = el('article', undefined, 'guide-card');
    card.append(el('h3', title), el('p', body));
    frag.append(card);
  }
  const note = el('div', undefined, 'guide-callout');
  note.append(
    el('strong', 'Neden gece herkes birine dokunuyor?'),
    el('p', 'Yüz yüze oynarken yalnızca vampir telefonla ilgilenirse hemen fark edilir. Köylü ve Soytarı da gece zararsız bir seçim yaptığı için kimsenin rolü ekran hareketinden anlaşılmaz.'),
  );
  frag.append(note);
  return frag;
}

function renderRolesTab(activeSet) {
  const frag = document.createDocumentFragment();
  const groups = [
    ['Köy Tarafı', ['villager', 'seer', 'guard', 'hunter', 'scout', 'healer']],
    ['Vampir Tarafı', ['vampire', 'trickster']],
    ['Tarafsız', ['jester']],
  ];
  for (const [heading, keys] of groups) {
    const ordered = activeSet?.size
      ? [...keys].sort((a, b) => Number(activeSet.has(b)) - Number(activeSet.has(a)))
      : keys;
    frag.append(el('h3', heading, 'guide-group'));
    for (const key of ordered) {
      const role = roles[key];
      const card = el('article', undefined, 'guide-card role-guide-card');
      card.dataset.team = role.team;
      const head = el('div', undefined, 'guide-card-head');
      head.append(el('strong', role.title));
      const badges = el('div', undefined, 'guide-badges');
      badges.append(el('span', `${role.minPlayers}+ kişi`, 'badge'));
      if (activeSet?.has(key)) badges.append(el('span', 'Bu oyunda', 'badge active'));
      head.append(badges);
      const tip = el('p', `İpucu · ${role.tip}`, 'guide-tip');
      card.append(head, el('p', role.description), tip);
      frag.append(card);
    }
  }
  return frag;
}

function renderBalanceTab() {
  const frag = document.createDocumentFragment();
  frag.append(el('p', 'Dengeli modda oyuncu sayısı arttıkça yeni roller otomatik açılır. Kurucu lobide hazır set seçebilir veya rolleri tek tek açıp kapatabilir.', 'guide-intro'));

  const table = el('div', undefined, 'balance-grid');
  for (const count of [4, 5, 6, 7, 8, 9, 11]) {
    const lineup = computeLineup(count, { preset: 'chaos', roles: PRESETS.chaos.roles, vampires: null });
    const summary = Object.entries(lineup.counts)
      .map(([key, qty]) => `${qty} ${roles[key].title}`)
      .join(' · ');
    const row = el('div', undefined, 'balance-row');
    row.append(el('span', `${count} kişi`, 'balance-count'), el('span', summary, 'balance-roles'));
    table.append(row);
  }
  frag.append(table);

  const tips = el('div', undefined, 'guide-callout');
  tips.append(
    el('strong', 'Yüz yüze oyun ipuçları'),
    el('p', '• Oda girişinde QR kodu göstererek herkesin 2 saniyede katılmasını sağla.'),
    el('p', '• Kurucu üst bardan Faz Sesini açarsa Gece/Şafak geçişleri tüm odaya ortak çanla duyurulur (seçim sırasında ses çıkmaz).'),
    el('p', '• İnterneti kopan veya yanlışlıkla çıkan oyuncular aynı kodla geri dönebilir; boş odalar 15 dakika açık kalır, 30 dakika hareketsiz kalan odalar otomatik kapanır.'),
  );
  frag.append(tips);
  return frag;
}

export function renderGuide(dialog, tab, state) {
  const validTab = ['rules', 'roles', 'balance'].includes(tab) ? tab : 'rules';
  dialog.dataset.tab = validTab;
  const titles = {
    rules: 'Nasıl oynanır?',
    roles: 'Kasabanın rolleri',
    balance: 'Denge ve ipuçları',
  };
  dialog.querySelector('#guide-title').textContent = titles[validTab];
  for (const button of dialog.querySelectorAll('[data-guide-tab]')) {
    const selected = button.dataset.guideTab === validTab;
    button.setAttribute('aria-selected', String(selected));
  }
  let activeSet = null;
  if (state?.room) {
    const lineup = computeLineup(Math.max(4, state.people.length), state.room.config);
    activeSet = lineup.activeSet;
  }
  const container = dialog.querySelector('#guide-content');
  if (validTab === 'rules') container.replaceChildren(renderRulesTab());
  else if (validTab === 'roles') container.replaceChildren(renderRolesTab(activeSet));
  else container.replaceChildren(renderBalanceTab());
}
