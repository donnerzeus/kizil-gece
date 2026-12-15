import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeLineup,
  CONFIGURABLE_ROLES,
  isVampireTeam,
  normalizeConfig,
  PRESETS,
  roles,
  targets,
  validCode,
} from '../src/rules.js';

const allRoles = Object.keys(roles);
const phases = ['lobby', 'night', 'day', 'vote', 'finished'];

test('invite codes accept exactly six unambiguous characters', () => {
  for (const character of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!') {
    assert.equal(validCode(character.repeat(6)), 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'.includes(character));
  }
  for (const code of ['ABCD2', 'ABCD234', 'abcd23', 'ABCD23\n']) assert.equal(validCode(code), false);
});

test('target options respect eligibility across all 9 roles and phases', () => {
  for (const role of allRoles) {
    for (const phase of phases) {
      for (const alive of [true, false]) {
        const people = [
          { id: 'me', role, alive },
          { id: 'v', role: 'vampire', alive: true },
          { id: 'tr', role: 'trickster', alive: true },
          { id: 'g', role: 'guard', alive: true },
          { id: 'dead', role: 'villager', alive: false },
          { id: 'last', role: 'villager', alive: true },
        ];
        const expectedNight = isVampireTeam(role)
          ? ['g', 'last']
          : role === 'guard'
            ? ['me', 'v', 'tr', 'g']
            : ['v', 'tr', 'g', 'last'];
        const actual = targets({ phase }, { id: 'me', role, lastGuard: 'last' }, people).map(({ id }) => id);
        assert.deepEqual(
          actual,
          !alive ? [] : phase === 'night' ? expectedNight : phase === 'vote' ? ['v', 'tr', 'g', 'last'] : [],
        );
      }
    }
  }
});

test('computeLineup invariants hold across all player counts, presets, and vampire overrides', () => {
  const roleSets = [
    [],
    PRESETS.classic.roles,
    PRESETS.balanced.roles,
    PRESETS.chaos.roles,
    ['hunter', 'jester', 'trickster'],
  ];
  for (let n = 4; n <= 12; n += 1) {
    for (const enabled of roleSets) {
      for (const vampires of [null, 1, 2, 3]) {
        const lineup = computeLineup(n, { preset: 'custom', vampires, roles: enabled });
        assert.equal(lineup.roles.length, n);
        const vampSide = lineup.roles.filter((r) => isVampireTeam(r)).length;
        assert.ok(vampSide >= 1, `n=${n} must have >=1 vampire`);
        assert.ok(vampSide < n - vampSide, `n=${n} vampires (${vampSide}) must be strictly fewer than non-vampires`);
        assert.ok(lineup.roles.includes('villager'), `n=${n} must always keep at least 1 villager`);
        for (const r of lineup.roles) {
          assert.ok(n >= roles[r].minPlayers, `role ${r} should not unlock at n=${n}`);
        }
        const tricksters = lineup.roles.filter((r) => r === 'trickster').length;
        if (tricksters > 0) {
          assert.ok(n >= 8 && vampSide >= 2, 'trickster requires 8+ players and 2+ vampires');
        }
      }
    }
  }
});

test('computeLineup unlocks progressive roles as player count grows in chaos preset', () => {
  assert.deepEqual(computeLineup(4, PRESETS.chaos).counts, { vampire: 1, seer: 1, villager: 2 });
  assert.deepEqual(computeLineup(5, PRESETS.chaos).counts, { vampire: 1, seer: 1, guard: 1, villager: 2 });
  assert.deepEqual(computeLineup(6, PRESETS.chaos).counts, { vampire: 1, seer: 1, guard: 1, hunter: 1, villager: 2 });
  assert.deepEqual(computeLineup(7, PRESETS.chaos).counts, { vampire: 2, seer: 1, guard: 1, hunter: 1, scout: 1, villager: 1 });
  assert.deepEqual(computeLineup(8, PRESETS.chaos).counts, { trickster: 1, vampire: 1, seer: 1, guard: 1, hunter: 1, scout: 1, jester: 1, villager: 1 });
  assert.deepEqual(computeLineup(9, PRESETS.chaos).counts, { trickster: 1, vampire: 1, seer: 1, guard: 1, hunter: 1, scout: 1, jester: 1, healer: 1, villager: 1 });
});

test('normalizeConfig is idempotent and strips unknown inputs', () => {
  const dirty = {
    preset: 'unknown',
    vampires: 99,
    roles: ['seer', 'not-a-role', 'hunter', 'seer'],
    revealOnDeath: false,
    earlyVote: 'yes',
  };
  const clean = normalizeConfig(dirty);
  assert.deepEqual(clean, {
    preset: 'balanced',
    vampires: null,
    roles: ['seer', 'hunter'],
    revealOnDeath: false,
    earlyVote: true,
  });
  assert.deepEqual(normalizeConfig(clean), clean);
  assert.equal(CONFIGURABLE_ROLES.length, 7);
});
