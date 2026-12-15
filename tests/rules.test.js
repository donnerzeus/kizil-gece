import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatChannel, targets, validCode } from '../src/rules.js';

const roles = ['vampire', 'villager', 'guard', 'seer'];
const phases = ['lobby', 'night', 'day', 'vote', 'finished'];

test('invite codes accept exactly six unambiguous characters', () => {
  for (const character of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!') {
    assert.equal(validCode(character.repeat(6)), 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'.includes(character));
  }
  for (const code of ['ABCD2','ABCD234','abcd23','ABCD23\n']) assert.equal(validCode(code), false);
});

test('only the appropriate team can write in each chat phase', () => {
  for (const phase of phases) {
    for (const role of roles) {
      assert.equal(chatChannel({ phase }, { role, alive: false }),
        ['lobby','finished'].includes(phase) ? 'public' : 'ghost');
      const expected = phase !== 'night' ? 'public' : role === 'vampire' ? 'vampire' : null;
      assert.equal(chatChannel({ phase }, { role, alive: true }), expected);
    }
  }
});

test('target options respect eligibility across roles and phases', () => {
  for (const role of roles) {
    for (const phase of phases) {
      for (const alive of [true, false]) {
        const people = [
          { id: 'me', role, alive },
          { id: 'v', role: 'vampire', alive: true },
          { id: 'g', role: 'guard', alive: true },
          { id: 'dead', role: 'villager', alive: false },
          { id: 'last', role: 'villager', alive: true },
        ];
        const expected = {
          vampire: ['g','last'], villager: [], seer: ['v','g','last'], guard: ['me','v','g'],
        };
        const actual = targets({ phase }, { id: 'me', role, lastGuard: 'last' }, people).map(({ id }) => id);
        assert.deepEqual(actual, !alive ? [] : phase === 'night' ? expected[role] :
          phase === 'vote' ? ['v','g','last'] : []);
      }
    }
  }
});
