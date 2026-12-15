export const roles = {
  villager: { title: 'Köylü', description: 'Gündüz söz al, çelişkileri yakala ve vampirleri kasabadan sür. Gece seçimin sonucu etkilemez.' },
  seer: { title: 'Kâhin', description: 'Her gece birinin hangi tarafta olduğunu öğren. Gördüğün bilgi yalnızca sana görünür.' },
  guard: { title: 'Bekçi', description: 'Geceleri bir kişiyi koru. Kendini koruyabilirsin. Aynı kişiyi art arda iki gece seçemezsin.' },
  vampire: { title: 'Vampir', description: 'Gece bir hedef seç. Vampirler arasında en çok oyu tek başına alan kişi hedef olur.' },
};

export const validCode = (code) => /^[A-HJ-NP-Z2-9]{6}$/.test(code);

export function targets(room, me, people) {
  const player = people.find((person) => person.id === me.id);
  if (!player.alive || !['night', 'vote'].includes(room.phase)) return [];
  if (room.phase === 'vote') return people.filter((person) => person.alive && person.id !== me.id);
  return people.filter((person) => person.alive &&
    (person.id !== me.id || me.role === 'guard') &&
    (me.role !== 'vampire' || person.role !== 'vampire') &&
    (me.role !== 'guard' || person.id !== me.lastGuard));
}
