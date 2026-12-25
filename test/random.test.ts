// Random replies and random input. The seed is fixed, so a failure happens again on the next run.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createSplitwiseClient, type SplitwiseClient } from '../src/client.ts';
import { isSplitwiseError, isSplitwiseInputError } from '../src/errors.ts';
import type { FetchLike } from '../src/internal/timed-fetch.ts';
import { matchPeople } from '../src/match.ts';
import { hundredthsToText, textToHundredths } from '../src/money.ts';
import { sendExpense } from '../src/send.ts';
import { checkShares, equalShares, exactShares } from '../src/shares.ts';

const SEED = 20300101;
const REPLY_ROUNDS = 2_500;
const INPUT_ROUNDS = 3_000;
const STALL_LIMIT_MS = 10;

/** The mulberry32 generator. */
function randomFrom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const below = (limit: number) => Math.floor(next() * limit);
  const pick = <Item>(items: readonly Item[]): Item => items[below(items.length)]!;
  return { next, below, pick, isChance: (share: number) => next() < share };
}
type Random = ReturnType<typeof randomFrom>;

const JUNK: (() => unknown)[] = [
  () => null, () => true, () => false, () => 0, () => -1, () => 1.5, () => 1e308, () => 9007199254740993, () => -1e21,
  () => '', () => ' ', () => '7', () => 'text', () => [], () => ({}), () => [null], () => [[]], () => ({ id: '1' }), () => ({ id: -5 }),
  () => ({ errors: [null, {}, 'no'] }),
];

function mutated(random: Random, value: unknown): unknown {
  if (random.isChance(0.12)) return random.pick(JUNK)();
  if (Array.isArray(value)) return random.isChance(0.1) ? {} : value.map((item) => mutated(random, item));
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value).filter(() => !random.isChance(0.08));
  if (random.isChance(0.05)) entries.push([random.pick(['errors', 'error', 'success', '__proto__']), random.pick(JUNK)()]);
  return Object.fromEntries(entries.map(([name, field]) => [name, mutated(random, field)]));
}

function randomReply(random: Random, validReply: unknown): Promise<Response> {
  const fault = random.below(100);
  if (fault === 0) return new Promise(() => {});
  if (fault === 1) return Promise.resolve(new Response(new ReadableStream({ start() {} })));
  if (fault === 2) return Promise.resolve(new Response(new ReadableStream({ start: (stream) => stream.error(new Error('cut off')) })));
  if (fault < 6) return Promise.reject(random.pick([new TypeError('fetch failed'), 'dropped', undefined, null]));
  const status = random.isChance(0.65) ? 200 : 200 + random.below(400);
  const headers: Record<string, string> = random.isChance(0.2)
    ? { 'Retry-After': random.pick(['0', '1', '999999999999999999999', '-3', 'soon', 'Wed, 01 Jan 2031 00:00:00 GMT']) }
    : {};
  if (status === 204 || status === 205 || status === 304) return Promise.resolve(new Response(null, { status, headers }));
  const text = random.isChance(0.12)
    ? random.pick(['', '<html>Bad gateway</html>', '[]', '"text"', '5', 'null', '{', '{"expense":{"id":1e400}}'])
    : JSON.stringify(mutated(random, validReply));
  return Promise.resolve(new Response(text, { status, headers }));
}

const person = { id: 1, first_name: 'Asha', balance: [{ currency_code: 'INR', amount: '5.0' }] };
const group = { id: 7, name: 'Trip', members: [person, { id: 2 }] };
const spent = { id: 50, description: 'Dinner', details: 'order-10001', users: [{ user_id: 1, user: person }] };
const shares = [{ person: { userId: 1 }, paidInHundredths: 200, owedInHundredths: 200 }];
const newExpense = { description: 'Dinner', groupId: 7, costInHundredths: 200, shares };
const debt = { owedToUserId: 1, owedByUserId: 2, amountInHundredths: 500, description: 'Taxi' };

type Operation = { isWrite: boolean; reply: unknown; run: (client: SplitwiseClient) => Promise<unknown> };
const read = (reply: unknown, run: Operation['run']): Operation => ({ isWrite: false, reply, run });
const write = (reply: unknown, run: Operation['run']): Operation => ({ isWrite: true, reply, run });
const success = { success: true, errors: {} };

const OPERATIONS: Operation[] = [
  read({ user: person }, (client) => client.users.getCurrent()),
  read({ user: person }, (client) => client.users.get(1)),
  write(person, (client) => client.users.update(1, { locale: 'en' })),
  read({ groups: [{ id: 0 }, group] }, (client) => client.groups.list()),
  read({ group }, (client) => client.groups.get(7)),
  write({ group }, (client) => client.groups.create({ name: 'Trip' })),
  write(success, (client) => client.groups.delete(7)),
  write(success, (client) => client.groups.restore(7)),
  write(success, (client) => client.groups.addUser(7, { userId: 2 })),
  write(success, (client) => client.groups.removeUser(7, 2)),
  read({ friends: [person] }, (client) => client.friends.list()),
  read({ friend: person }, (client) => client.friends.get(1)),
  write({ friend: person }, (client) => client.friends.create({ email: 'asha@example.com' })),
  write({ users: [person], errors: { base: ['one failed'] } }, (client) => client.friends.createMany([{ email: 'asha@example.com' }])),
  write(success, (client) => client.friends.delete(1)),
  read({ currencies: [{ currency_code: 'INR' }] }, (client) => client.currencies.list()),
  read({ categories: [{ id: 1, subcategories: [{ id: 2 }] }] }, (client) => client.categories.list()),
  read({ expense: spent }, (client) => client.expenses.get(50)),
  read({ expenses: [spent] }, (client) => client.expenses.list()),
  read({ expenses: [spent] }, async (client) => {
    let count = 0;
    for await (const found of client.expenses.listAll()) count += found.id > 0 ? 1 : 0;
    return count;
  }),
  write({ expenses: [spent], errors: {} }, (client) => client.expenses.create(newExpense)),
  write({ expenses: [spent], errors: {} }, (client) => client.expenses.create({ ...newExpense, receipt: new Blob(['x'], { type: 'image/png' }) })),
  write({ expenses: [spent], errors: {} }, (client) => client.expenses.recordPayment({ fromUserId: 1, toUserId: 2, amountInHundredths: 500 })),
  write({ expenses: [spent], errors: {} }, (client) => client.expenses.createDebt(debt)),
  write({ expenses: [spent], errors: {} }, (client) => client.expenses.update(50, { description: 'Lunch' })),
  write(success, (client) => client.expenses.delete(50)),
  write(success, (client) => client.expenses.restore(50)),
  read({ comments: [{ id: 3 }] }, (client) => client.comments.list(50)),
  write({ comment: { id: 3 } }, (client) => client.comments.create(50, 'Thanks')),
  write({ comment: { id: 3 } }, (client) => client.comments.delete(3)),
  read({ notifications: [{ id: 4, source: { id: 1 } }] }, (client) => client.notifications.list()),
  read({ anything: { a_b: [1] } }, (client) => client.request({ method: 'GET', path: 'get_main_data' })),
  write({ anything: 1 }, (client) => client.request({ method: 'POST', path: 'parse_sentence', body: { input: 'I owe Ravi 5' } })),
];

/** sendExpense reads as well as writes, so it is checked against a mix of its replies. */
const SEND_REPLY = { expense: { id: 50 }, expenses: [spent], errors: {} };

function clientWith(fetch: FetchLike) {
  const attempts: unknown[] = [];
  const client = createSplitwiseClient({
    accessToken: 'token-abc123',
    timeoutMs: STALL_LIMIT_MS,
    fetch,
    sleep: async () => {},
    onCall: (event) => attempts.push(event),
  });
  return { client, attempts };
}

async function endOf(promise: Promise<unknown>, context: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    assert.ok(isSplitwiseError(error), `${context}: ${String((error as Error)?.stack ?? error)}`);
  }
}

describe('random replies', () => {
  test('every call ends in a value or a SplitwiseError, and a write is sent once', async () => {
    const random = randomFrom(SEED);
    for (let round = 0; round < REPLY_ROUNDS; round += 1) {
      const isSend = round % 10 === 0;
      const operation = isSend ? undefined : OPERATIONS[round % OPERATIONS.length]!;
      const methods: string[] = [];
      let lastText = '';
      const { client, attempts } = clientWith((url, init) => {
        methods.push(init.method!);
        // Later pages are usually empty, as a real list ends.
        const isLaterPage = url.includes('offset=') && !url.includes('offset=0') && random.isChance(0.8);
        const valid = isLaterPage ? { expenses: [] } : (operation?.reply ?? SEND_REPLY);
        lastText = url;
        return randomReply(random, valid);
      });
      const run = operation
        ? operation.run(client)
        : sendExpense(client, { expense: { ...newExpense, date: '2030-01-02' }, reference: 'order-10001', savedExpenseId: random.isChance(0.5) ? 50 : null });
      const context = `round ${round} of seed ${SEED}, ${lastText}`;
      await endOf(run, context);
      const writeCount = methods.filter((method) => method === 'POST').length;
      if (!operation) assert.ok(writeCount <= 1, context);
      else assert.equal(writeCount, operation.isWrite ? 1 : 0, context);
      assert.equal(attempts.length, methods.length, context);
    }
  });

  test('a reply nested thousands deep is an error, not a crash', async () => {
    const deep = `${'{"a":'.repeat(50_000)}1${'}'.repeat(50_000)}`;
    for (const text of [`{"user":{"id":1,"extra":${deep}}}`, `{"errors":${deep}}`, `{"success":false,"error":${deep}}`]) {
      for (const status of [200, 400]) {
        const { client } = clientWith(async () => new Response(text, { status }));
        await endOf(client.users.getCurrent(), `status ${status}, ${text.slice(0, 30)}`);
      }
    }
  });
});

const ODD_VALUES: unknown[] = [
  undefined, null, true, 0, 1, 2, 3, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, '', ' ', '1', '12.50', '-3', '1e3', 'Asha', 'asha ',
  'ＡＳＨＡ', 'Asha Iyer', 'asha@example.com', [], {}, [null],
];

function refusesOrAnswers(run: () => unknown, input: unknown): void {
  try {
    run();
  } catch (error) {
    assert.ok(isSplitwiseInputError(error), `${JSON.stringify(input)}: ${String((error as Error)?.stack ?? error)}`);
  }
}

/** Mostly the expected shape, sometimes anything at all. */
const oddOr = (random: Random, make: () => unknown): any => (random.isChance(0.1) ? random.pick(ODD_VALUES) : make());
const listOf = (random: Random, make: () => unknown): any =>
  oddOr(random, () => Array.from({ length: random.below(5) }, () => oddOr(random, make)));

describe('random input', () => {
  test('money and shares give a result or a SplitwiseInputError', () => {
    const random = randomFrom(SEED);
    const value = (): any => random.pick(ODD_VALUES);
    const userId = () => oddOr(random, () => 1 + random.below(4));
    const amount = () => oddOr(random, () => random.below(4) * 100);
    for (let round = 0; round < INPUT_ROUNDS; round += 1) {
      const single = value();
      refusesOrAnswers(() => hundredthsToText(single), single);
      refusesOrAnswers(() => textToHundredths(single), single);
      const equal = { costInHundredths: amount(), userIds: listOf(random, userId), paidByUserId: userId(), smallestUnitInHundredths: oddOr(random, () => random.pick([1, 100, undefined])) };
      refusesOrAnswers(() => equalShares(equal), equal);
      const exact = { costInHundredths: amount(), paidByUserId: userId(), owed: listOf(random, () => ({ userId: userId(), owedInHundredths: amount() })) };
      refusesOrAnswers(() => exactShares(exact), exact);
      const check = {
        costInHundredths: amount(),
        description: oddOr(random, () => undefined),
        date: oddOr(random, () => undefined),
        shares: listOf(random, () => ({ person: oddOr(random, () => ({ userId: userId() })), paidInHundredths: amount(), owedInHundredths: amount() })),
      };
      refusesOrAnswers(() => checkShares(check), check);
      refusesOrAnswers(() => checkShares(single as any), single);
      refusesOrAnswers(() => equalShares(single as any), single);
      refusesOrAnswers(() => exactShares(single as any), single);
    }
  });

  test('matching gives a result or a SplitwiseInputError, and pairs no member twice', () => {
    const random = randomFrom(SEED);
    const name = () => oddOr(random, () => random.pick(['Asha', 'asha', 'Asha Iyer', 'Ravi', '', 'ravi@example.com']));
    for (let round = 0; round < INPUT_ROUNDS; round += 1) {
      const people = listOf(random, () => ({ personId: oddOr(random, () => `p${random.below(30)}`), name: name(), email: name(), userId: oddOr(random, () => random.below(5)) }));
      const members = listOf(random, () => ({ id: oddOr(random, () => random.below(5)), firstName: name(), lastName: name(), email: name() }));
      const input = { people, members };
      refusesOrAnswers(() => {
        const { matched, unmatched, unpairedMembers } = matchPeople(people, members);
        const takenIds = [...matched.values()];
        assert.equal(new Set(takenIds).size, takenIds.length, JSON.stringify(input));
        assert.equal(matched.size + unmatched.length, people.length, JSON.stringify(input));
        assert.ok(unpairedMembers.every((member) => !takenIds.includes(member.id)), JSON.stringify(input));
      }, input);
    }
  });
});
