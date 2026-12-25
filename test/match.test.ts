import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { matchPeople, type MatchMember, type MatchPerson } from '../src/match.ts';

const person = (personId: string, name: string, extra: Partial<MatchPerson> = {}): MatchPerson => ({ personId, name, ...extra });
const member = (id: number, firstName: string, lastName: string | null = null, email: string | null = null): MatchMember => ({
  id,
  firstName,
  lastName,
  email,
});
const pairs = (people: MatchPerson[], members: MatchMember[]) => Object.fromEntries(matchPeople(people, members).matched);

describe('matching', () => {
  test('confirmed pairing, then email, then full name, then first name', () => {
    const people = [
      person('a', 'Someone', { userId: 1 }),
      person('b', 'Other', { email: 'RAVI@example.com ' }),
      person('c', '  meera   IYER '),
      person('d', 'Kabir'),
    ];
    const members = [member(1, 'Asha'), member(2, 'Ravi', 'Rao', 'ravi@example.com'), member(3, 'Meera', 'Iyer'), member(4, 'Kabir', 'Das'), member(5, 'Zoya')];
    const result = matchPeople(people, members);
    assert.deepEqual(Object.fromEntries(result.matched), { a: 1, b: 2, c: 3, d: 4 });
    assert.deepEqual(result.unpairedMembers, [member(5, 'Zoya')]);
    assert.deepEqual(result.unmatched, []);
  });

  test('a confirmed member who left is matched afresh', () => {
    assert.deepEqual(pairs([person('a', 'Asha', { userId: 99 })], [member(1, 'Asha')]), { a: 1 });
  });

  test('two people confirmed to one member: neither keeps it', () => {
    const result = matchPeople([person('a', 'A', { userId: 1 }), person('b', 'B', { userId: 1 })], [member(1, 'Asha')]);
    assert.equal(result.matched.size, 0);
    assert.deepEqual(result.unmatched.map((entry) => entry.reason), ['tie', 'tie']);
  });

  test('ties are reported', () => {
    for (const [people, members] of [
      [[person('a', 'Ravi Rao')], [member(1, 'Ravi', 'Rao'), member(2, 'Ravi', 'Rao')]],
      [[person('a', 'x', { email: 'r@example.com' })], [member(1, 'A', null, 'r@example.com'), member(2, 'B', null, 'r@example.com')]],
      [[person('a', 'Ravi')], [member(1, 'Ravi', 'Rao'), member(2, 'Ravi', 'Das')]],
    ] as const) {
      const result = matchPeople(people, members);
      assert.equal(result.matched.size, 0);
      assert.deepEqual(result.unmatched, [{ personId: 'a', reason: 'tie' }]);
    }
  });

  test('a taken member still counts for a shared first name', () => {
    const result = matchPeople([person('a', 'Ravi'), person('b', 'x', { userId: 1 })], [member(1, 'Ravi', 'Rao'), member(2, 'Ravi', 'Das')]);
    assert.deepEqual(Object.fromEntries(result.matched), { b: 1 });
    assert.deepEqual(result.unmatched, [{ personId: 'a', reason: 'tie' }]);
  });

  test('full-width and differently composed letters match', () => {
    assert.deepEqual(pairs([person('a', 'ＡＳＨＡ'), person('b', 'Zoe\u0308')], [member(1, 'asha'), member(2, 'Zoë')]), { a: 1, b: 2 });
  });

  test('nobody and nothing', () => {
    assert.deepEqual(matchPeople([], [member(1, 'A')]).unpairedMembers.length, 1);
    assert.deepEqual(matchPeople([person('a', 'A')], []).unmatched, [{ personId: 'a', reason: 'none' }]);
  });

  test('two people with one personId are refused', () => {
    assert.throws(() => matchPeople([person('a', 'x'), person('a', 'y')], []));
  });

  test('the order of the inputs changes nothing', () => {
    const people = [
      person('a', 'Ravi'),
      person('b', 'Ravi Rao'),
      person('c', 'Asha', { userId: 4 }),
      person('d', 'Asha', { userId: 4 }),
      person('e', 'x', { email: 'm@example.com' }),
      person('f', 'Meera'),
      person('g', ''),
    ];
    const members = [member(1, 'Ravi', 'Rao'), member(2, 'Meera', 'A', 'm@example.com'), member(3, 'Meera', 'B'), member(4, 'Asha'), member(5, '')];
    const summary = (result: ReturnType<typeof matchPeople>) => ({
      matched: [...result.matched].sort(),
      unmatched: result.unmatched.map((entry) => `${entry.personId}:${entry.reason}`).sort(),
      unpaired: result.unpairedMembers.map((entry) => entry.id).sort(),
    });
    const expected = summary(matchPeople(people, members));
    let seed = 7;
    const shuffled = <Item>(items: Item[]) =>
      items
        .map((item) => ({ item, order: (seed = (seed * 48_271) % 2_147_483_647) }))
        .sort((first, second) => first.order - second.order)
        .map(({ item }) => item);
    for (let round = 0; round < 200; round += 1) assert.deepEqual(summary(matchPeople(shuffled(people), shuffled(members))), expected);
  });
});
