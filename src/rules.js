export const roles = {
  villager: { title: 'Köylü', description: 'Gündüz söz al, çelişkileri yakala ve vampirleri oylamayla kasabadan sür.' },
  seer: { title: 'Kâhin', description: 'Her gece birinin hangi tarafta olduğunu öğren. Gördüğün bilgi yalnızca sana görünür.', action: 'İncele' },
  guard: { title: 'Bekçi', description: 'Geceleri bir kişiyi koru. Kendini koruyabilirsin. Aynı kişiyi art arda iki gece seçemezsin.', action: 'Koru' },
  vampire: { title: 'Vampir', description: 'Gece vampirlerle fısıldaş ve bir hedef seç. Gündüz meydana karış.', action: 'Hedef seç' },
};

export const validCode = (code) => /^[A-HJ-NP-Z2-9]{6}$/.test(code);

export function chatChannel(room, player) {
  if (room.phase === 'lobby' || room.phase === 'finished') return 'public';
  if (!player.alive) return 'ghost';
  if (room.phase === 'day' || room.phase === 'vote') return 'public';
  return player.role === 'vampire' ? 'vampire' : null;
}

export function targets(room, me, people) {
  const player = people.find((person) => person.id === me.id);
  if (!player.alive || (room.phase !== 'vote' && (room.phase !== 'night' || !roles[me.role]?.action))) return [];
  if (room.phase === 'vote') return people.filter((person) => person.alive && person.id !== me.id);
  return people.filter((person) => person.alive &&
    (person.id !== me.id || me.role === 'guard') &&
    (me.role !== 'vampire' || person.role !== 'vampire') &&
    (me.role !== 'guard' || person.id !== me.lastGuard));
}
