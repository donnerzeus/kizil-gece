export const roles = {
  villager: {
    title: 'Köylü',
    team: 'village',
    teamLabel: 'Köy tarafı',
    minPlayers: 4,
    configurable: false,
    art: 'villager',
    description: 'Gündüz söz al, çelişkileri yakala ve vampirleri kasabadan sür. Gece seçimin sonucu etkilemez.',
    tip: 'Gece kartını açıp birini seçmen vampirlerin telefon hareketiyle belli olmasını engeller.',
  },
  seer: {
    title: 'Kâhin',
    team: 'village',
    teamLabel: 'Köy tarafı',
    minPlayers: 4,
    configurable: true,
    art: 'seer',
    description: 'Her gece birinin hangi tarafta olduğunu öğren. Gördüğün bilgi yalnızca sana görünür.',
    tip: 'Hemen kimliğini açık etmek yerine 1–2 tur bilgi toplayıp güvenilir kanıtla konuş.',
  },
  guard: {
    title: 'Bekçi',
    team: 'village',
    teamLabel: 'Köy tarafı',
    minPlayers: 5,
    configurable: true,
    art: 'guard',
    description: 'Geceleri bir kişiyi vampir saldırısından koru. Kendini koruyabilirsin; aynı kişiyi art arda iki gece seçemezsin.',
    tip: 'Kâhin olduğunu sezdiğin oyuncuyu veya tartışmada öne çıkan köylüyü kollamaya çalış.',
  },
  hunter: {
    title: 'Avcı',
    team: 'village',
    teamLabel: 'Köy tarafı',
    minPlayers: 6,
    configurable: true,
    art: 'guard',
    description: 'Her gece gizlice bir tetik hedefi işaretle. Gece veya gündüz elenirsen son işaretlediğin kişiyi yanında götürürsün.',
    tip: 'Her gece en çok şüphelendiğin oyuncuyu güncel tut; elendiğin an hedefin düşer.',
  },
  scout: {
    title: 'İzci',
    team: 'village',
    teamLabel: 'Köy tarafı',
    minPlayers: 7,
    configurable: true,
    art: 'seer',
    description: 'Gece bir oyuncuyu gözetle; o gece gerçek bir rol hamlesi yapıp yapmadığını öğren.',
    tip: 'Köylü ve Soytarı evinde sakin görünür; hareketli gördüğün kişi ya özel köy rolüdür ya da vampirdir.',
  },
  healer: {
    title: 'Şifacı',
    team: 'village',
    teamLabel: 'Köy tarafı',
    minPlayers: 9,
    configurable: true,
    art: 'seer',
    description: 'Oyun boyunca bir kez gece zehri kullanabilirsin. Zehirlemediğin gecelerde sıradan gözlem seçimi yap.',
    tip: 'Zehrini ilk gecede harcama; emin olduğun bir vampiri Bekçi korumasına takılmadan eleyebilirsin.',
  },
  vampire: {
    title: 'Vampir',
    team: 'vampire',
    teamLabel: 'Vampir tarafı',
    minPlayers: 4,
    configurable: false,
    art: 'vampire',
    description: 'Gece bir hedef seç. Vampirler arasında en çok oyu tek başına alan kişi hedef olur.',
    tip: 'Diğer vampirlerle gündüz çok aşırı savunmaya geçmeden aynı hedefe yönelmeye çalış.',
  },
  trickster: {
    title: 'Hilekâr Vampir',
    team: 'vampire',
    teamLabel: 'Vampir tarafı',
    minPlayers: 8,
    configurable: true,
    art: 'vampire',
    description: 'Vampir ekibindesin ve gece ortak hedef seçersin. Kâhin sana baktığında Köy tarafında görünürsün.',
    tip: 'Kâhin seni masum ilan ettiğinde kasabanın güvenini kazanıp oylamaları yönlendirebilirsin.',
  },
  jester: {
    title: 'Soytarı',
    team: 'neutral',
    teamLabel: 'Tarafsız',
    minPlayers: 7,
    configurable: true,
    art: 'villager',
    description: 'Tek amacın gündüz meydan oylamasında kasabadan sürülmek. Oylamayla elenirsen oyunu tek başına kazanırsın.',
    tip: 'Ne çok sessiz kal ne de hemen Soytarı olduğunu belli et; tam bir şüpheli vampir gibi davran.',
  },
};

export const CONFIGURABLE_ROLES = ['seer', 'guard', 'hunter', 'scout', 'jester', 'trickster', 'healer'];
export const VILLAGE_SPECIAL_ORDER = ['seer', 'guard', 'hunter', 'scout', 'jester', 'healer'];

export const PRESETS = {
  classic: {
    label: 'Klasik',
    summary: 'Vampir, Kâhin, Bekçi ve Köylüler',
    roles: ['seer', 'guard'],
    revealOnDeath: true,
    earlyVote: true,
  },
  balanced: {
    label: 'Dengeli',
    summary: 'Kişi sayısı arttıkça Avcı, İzci ve Hilekâr açılır',
    roles: ['seer', 'guard', 'hunter', 'scout', 'trickster'],
    revealOnDeath: true,
    earlyVote: true,
  },
  chaos: {
    label: 'Kaos',
    summary: 'Soytarı ve Şifacı dahil tüm özel roller',
    roles: ['seer', 'guard', 'hunter', 'scout', 'jester', 'trickster', 'healer'],
    revealOnDeath: true,
    earlyVote: true,
  },
};

export const DEFAULT_CONFIG = {
  preset: 'balanced',
  vampires: null,
  roles: [...PRESETS.balanced.roles],
  revealOnDeath: true,
  earlyVote: true,
};

export const isVampireTeam = (role) => role === 'vampire' || role === 'trickster';
export const validCode = (code) => /^[A-HJ-NP-Z2-9]{6}$/.test(code);
export const defaultVampiresFor = (n) => (n >= 11 ? 3 : n >= 7 ? 2 : 1);
export const maxVampiresFor = (n) => Math.max(1, Math.min(3, Math.floor((n - 1) / 2)));

export function normalizeConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const preset = ['classic', 'balanced', 'chaos', 'custom'].includes(source.preset)
    ? source.preset
    : DEFAULT_CONFIG.preset;
  const rawRoles = Array.isArray(source.roles) ? source.roles : DEFAULT_CONFIG.roles;
  const enabled = CONFIGURABLE_ROLES.filter((key) => rawRoles.includes(key));
  const rawVamps = Number(source.vampires);
  const vampires = Number.isInteger(rawVamps) && rawVamps >= 1 && rawVamps <= 3 ? rawVamps : null;
  return {
    preset,
    vampires,
    roles: enabled,
    revealOnDeath: source.revealOnDeath !== false,
    earlyVote: source.earlyVote !== false,
  };
}

export function computeLineup(playerCount, rawConfig) {
  const n = Math.max(4, Math.min(12, Math.floor(playerCount || 4)));
  const config = normalizeConfig(rawConfig);
  const enabled = new Set(config.roles);
  const maxV = maxVampiresFor(n);
  const desiredV = config.vampires ?? defaultVampiresFor(n);
  const vampireTotal = Math.max(1, Math.min(maxV, desiredV));

  const lineup = [];
  const useTrickster = enabled.has('trickster') && n >= roles.trickster.minPlayers && vampireTotal >= 2;
  if (useTrickster) {
    lineup.push('trickster');
    for (let i = 1; i < vampireTotal; i += 1) lineup.push('vampire');
  } else {
    for (let i = 0; i < vampireTotal; i += 1) lineup.push('vampire');
  }

  const remaining = n - vampireTotal;
  const maxSpecials = Math.max(0, remaining - 1);
  let specials = 0;
  for (const key of VILLAGE_SPECIAL_ORDER) {
    if (specials >= maxSpecials) break;
    if (enabled.has(key) && n >= roles[key].minPlayers) {
      lineup.push(key);
      specials += 1;
    }
  }
  while (lineup.length < n) lineup.push('villager');

  const counts = {};
  for (const key of lineup) counts[key] = (counts[key] || 0) + 1;
  return {
    playerCount: n,
    vampireTotal,
    roles: lineup,
    counts,
    activeSet: new Set(lineup),
  };
}

export function targets(room, me, people) {
  const player = people.find((person) => person.id === me.id);
  if (!player?.alive || !['night', 'vote'].includes(room.phase)) return [];
  if (room.phase === 'vote') return people.filter((person) => person.alive && person.id !== me.id);
  return people.filter((person) => person.alive &&
    (person.id !== me.id || me.role === 'guard') &&
    (!isVampireTeam(me.role) || !isVampireTeam(person.role)) &&
    (me.role !== 'guard' || person.id !== me.lastGuard));
}
