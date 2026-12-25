import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { SplitwiseClient } from '../src/client.ts';
import { rejectionOf, testClient, TOKEN, json } from './helpers.ts';

const DOCUMENTED_PATHS = [
  'get_current_user',
  'get_user/{id}',
  'update_user/{id}',
  'get_groups',
  'get_group/{id}',
  'create_group',
  'delete_group/{id}',
  'undelete_group/{id}',
  'add_user_to_group',
  'remove_user_from_group',
  'get_friends',
  'get_friend/{id}',
  'create_friend',
  'create_friends',
  'delete_friend/{id}',
  'get_currencies',
  'get_expense/{id}',
  'get_expenses',
  'create_expense',
  'update_expense/{id}',
  'delete_expense/{id}',
  'undelete_expense/{id}',
  'get_comments',
  'create_comment',
  'delete_comment/{id}',
  'get_notifications',
  'get_categories',
];

type Case = {
  documented: string;
  run: (client: SplitwiseClient) => Promise<unknown>;
  method: 'GET' | 'POST';
  path: string;
  query?: Record<string, string>;
  body?: unknown;
  reply: unknown;
  result: unknown;
};

const CASES: Case[] = [
  {
    documented: 'get_current_user',
    run: (client) => client.users.getCurrent(),
    method: 'GET',
    path: 'get_current_user',
    reply: { user: { id: 1, first_name: 'Asha', default_currency: 'INR', notifications: { added_as_friend: true }, new_field: { a_b: 1 } } },
    result: { id: 1, firstName: 'Asha', defaultCurrency: 'INR', notifications: { addedAsFriend: true }, newField: { aB: 1 } },
  },
  {
    documented: 'get_user/{id}',
    run: (client) => client.users.get(5),
    method: 'GET',
    path: 'get_user/5',
    reply: { user: { id: 5, last_name: null } },
    result: { id: 5, lastName: null },
  },
  {
    documented: 'update_user/{id}',
    run: (client) => client.users.update(1, { firstName: 'Asha', defaultCurrency: 'USD' }),
    method: 'POST',
    path: 'update_user/1',
    body: { first_name: 'Asha', default_currency: 'USD' },
    reply: { id: 1, first_name: 'Asha' },
    result: { id: 1, firstName: 'Asha' },
  },
  {
    documented: 'get_groups',
    run: (client) => client.groups.list(),
    method: 'GET',
    path: 'get_groups',
    reply: { groups: [{ id: 0, name: 'Non-group expenses' }, { id: 7, name: 'Flat', group_type: 'home' }] },
    result: [{ id: 7, name: 'Flat', groupType: 'home' }],
  },
  {
    documented: 'get_group/{id}',
    run: (client) => client.groups.get(7),
    method: 'GET',
    path: 'get_group/7',
    reply: { group: { id: 7, members: [{ id: 1, first_name: 'Asha' }], simplify_by_default: true } },
    result: { id: 7, members: [{ id: 1, firstName: 'Asha' }], simplifyByDefault: true },
  },
  {
    documented: 'create_group',
    run: (client) =>
      client.groups.create({ name: 'Trip', groupType: 'trip', users: [{ userId: 2 }, { email: 'ravi@example.com', firstName: 'Ravi' }] }),
    method: 'POST',
    path: 'create_group',
    body: { name: 'Trip', group_type: 'trip', users__0__user_id: 2, users__1__email: 'ravi@example.com', users__1__first_name: 'Ravi' },
    reply: { group: { id: 8, name: 'Trip' } },
    result: { id: 8, name: 'Trip' },
  },
  {
    documented: 'delete_group/{id}',
    run: (client) => client.groups.delete(7),
    method: 'POST',
    path: 'delete_group/7',
    reply: { success: true },
    result: undefined,
  },
  {
    documented: 'undelete_group/{id}',
    run: (client) => client.groups.restore(7),
    method: 'POST',
    path: 'undelete_group/7',
    reply: { success: true },
    result: undefined,
  },
  {
    documented: 'add_user_to_group',
    run: (client) => client.groups.addUser(7, { email: 'ravi@example.com', firstName: 'Ravi', lastName: 'Rao' }),
    method: 'POST',
    path: 'add_user_to_group',
    body: { group_id: 7, email: 'ravi@example.com', first_name: 'Ravi', last_name: 'Rao' },
    reply: { success: true, user: { id: 12, first_name: 'Ravi' }, errors: {} },
    result: { id: 12, firstName: 'Ravi' },
  },
  {
    documented: 'remove_user_from_group',
    run: (client) => client.groups.removeUser(7, 2),
    method: 'POST',
    path: 'remove_user_from_group',
    body: { group_id: 7, user_id: 2 },
    reply: { success: true, errors: {} },
    result: undefined,
  },
  {
    documented: 'get_friends',
    run: (client) => client.friends.list(),
    method: 'GET',
    path: 'get_friends',
    reply: { friends: [{ id: 2, groups: [{ group_id: 7, balance: [{ currency_code: 'INR', amount: '-5.02' }] }] }] },
    result: [{ id: 2, groups: [{ groupId: 7, balance: [{ currencyCode: 'INR', amount: '-5.02' }] }] }],
  },
  {
    documented: 'get_friend/{id}',
    run: (client) => client.friends.get(2),
    method: 'GET',
    path: 'get_friend/2',
    reply: { friend: { id: 2 } },
    result: { id: 2 },
  },
  {
    documented: 'create_friend',
    run: (client) => client.friends.create({ email: 'ravi@example.com', firstName: 'Ravi' }),
    method: 'POST',
    path: 'create_friend',
    body: { user_email: 'ravi@example.com', user_first_name: 'Ravi' },
    reply: { friend: { id: 2 } },
    result: { id: 2 },
  },
  {
    documented: 'create_friends',
    run: (client) => client.friends.createMany([{ email: 'ravi@example.com', firstName: 'Ravi' }, { email: 'meera@example.com' }]),
    method: 'POST',
    path: 'create_friends',
    body: { users__0__email: 'ravi@example.com', users__0__first_name: 'Ravi', users__1__email: 'meera@example.com' },
    reply: { users: [{ id: 2 }], errors: { base: ['Please supply a name for this user'] } },
    result: { added: [{ id: 2 }], reasons: ['Please supply a name for this user'] },
  },
  {
    documented: 'delete_friend/{id}',
    run: (client) => client.friends.delete(2),
    method: 'POST',
    path: 'delete_friend/2',
    reply: { success: true, errors: [] },
    result: undefined,
  },
  {
    documented: 'get_currencies',
    run: (client) => client.currencies.list(),
    method: 'GET',
    path: 'get_currencies',
    reply: { currencies: [{ currency_code: 'INR', unit: 'Rs' }] },
    result: [{ currencyCode: 'INR', unit: 'Rs' }],
  },
  {
    documented: 'get_expense/{id}',
    run: (client) => client.expenses.get(51),
    method: 'GET',
    path: 'get_expense/51',
    reply: { expense: { id: 51, group_id: null, users: [{ user_id: 1, owed_share: '4.5' }] } },
    result: { id: 51, groupId: null, users: [{ userId: 1, owedShare: '4.5' }] },
  },
  {
    documented: 'get_expenses',
    run: (client) => client.expenses.list({ groupId: 7, datedAfter: '2030-01-01T00:00:00Z', limit: 5, offset: 0 }),
    method: 'GET',
    path: 'get_expenses',
    query: { group_id: '7', dated_after: '2030-01-01T00:00:00Z', limit: '5', offset: '0' },
    reply: { expenses: [{ id: 51 }] },
    result: [{ id: 51 }],
  },
  {
    documented: 'create_expense',
    run: (client) =>
      client.expenses.create({
        description: 'Lunch',
        groupId: 0,
        costInHundredths: 1250,
        currencyCode: 'INR',
        categoryId: 15,
        date: '2030-01-01T10:00:00Z',
        shares: [
          { person: { userId: 1 }, paidInHundredths: 1250, owedInHundredths: 625 },
          { person: { email: 'ravi@example.com', firstName: 'Ravi', lastName: 'Rao' }, paidInHundredths: 0, owedInHundredths: 625 },
        ],
      }),
    method: 'POST',
    path: 'create_expense',
    body: {
      cost: '12.50',
      description: 'Lunch',
      group_id: 0,
      currency_code: 'INR',
      category_id: 15,
      date: '2030-01-01T10:00:00Z',
      users__0__user_id: 1,
      users__0__paid_share: '12.50',
      users__0__owed_share: '6.25',
      users__1__email: 'ravi@example.com',
      users__1__first_name: 'Ravi',
      users__1__last_name: 'Rao',
      users__1__paid_share: '0.00',
      users__1__owed_share: '6.25',
    },
    reply: { expenses: [{ id: 52 }], errors: {} },
    result: { id: 52 },
  },
  {
    documented: 'update_expense/{id}',
    run: (client) => client.expenses.update(52, { description: 'Dinner' }),
    method: 'POST',
    path: 'update_expense/52',
    body: { description: 'Dinner' },
    reply: { expenses: [{ id: 52, description: 'Dinner' }], errors: {} },
    result: { id: 52, description: 'Dinner' },
  },
  {
    documented: 'delete_expense/{id}',
    run: (client) => client.expenses.delete(52),
    method: 'POST',
    path: 'delete_expense/52',
    reply: { success: true },
    result: undefined,
  },
  {
    documented: 'undelete_expense/{id}',
    run: (client) => client.expenses.restore(52),
    method: 'POST',
    path: 'undelete_expense/52',
    reply: { success: true },
    result: undefined,
  },
  {
    documented: 'get_comments',
    run: (client) => client.comments.list(52),
    method: 'GET',
    path: 'get_comments',
    query: { expense_id: '52' },
    reply: { comments: [{ id: 3, comment_type: 'User' }] },
    result: [{ id: 3, commentType: 'User' }],
  },
  {
    documented: 'create_comment',
    run: (client) => client.comments.create(52, 'Thanks'),
    method: 'POST',
    path: 'create_comment',
    body: { expense_id: 52, content: 'Thanks' },
    reply: { comment: { id: 3, relation_id: 52 } },
    result: { id: 3, relationId: 52 },
  },
  {
    documented: 'delete_comment/{id}',
    run: (client) => client.comments.delete(3),
    method: 'POST',
    path: 'delete_comment/3',
    reply: { comment: { id: 3, deleted_at: '2030-01-01T00:00:00Z' } },
    result: { id: 3, deletedAt: '2030-01-01T00:00:00Z' },
  },
  {
    documented: 'get_notifications',
    run: (client) => client.notifications.list({ limit: 0, updatedAfter: '2030-01-01T00:00:00Z' }),
    method: 'GET',
    path: 'get_notifications',
    query: { limit: '0', updated_after: '2030-01-01T00:00:00Z' },
    reply: { notifications: [{ id: 4, image_shape: 'circle' }] },
    result: [{ id: 4, imageShape: 'circle' }],
  },
  {
    documented: 'get_categories',
    run: (client) => client.categories.list(),
    method: 'GET',
    path: 'get_categories',
    reply: { categories: [{ id: 1, name: 'Utilities', subcategories: [{ id: 48, icon_types: {} }] }] },
    result: [{ id: 1, name: 'Utilities', subcategories: [{ id: 48, iconTypes: {} }] }],
  },
];

const NEEDS_NO_LOGIN = ['get_currencies', 'get_categories'];

describe('every documented call', () => {
  for (const item of CASES) {
    test(item.documented, async () => {
      const { client, requests } = testClient(() => json(item.reply));
      assert.deepEqual(await item.run(client), item.result);
      assert.equal(requests.length, 1);
      const [sent] = requests;
      assert.equal(sent?.method, item.method);
      assert.equal(sent?.path, item.path);
      assert.deepEqual(sent?.query, item.query ?? {});
      assert.deepEqual(sent?.body, item.body);
      assert.equal(sent?.headers['authorization'], NEEDS_NO_LOGIN.includes(item.documented) ? undefined : `Bearer ${TOKEN}`);
    });
  }

  test('all 27 documented paths are called', () => {
    assert.equal(DOCUMENTED_PATHS.length, 27);
    assert.deepEqual(CASES.map((item) => item.documented).sort(), [...DOCUMENTED_PATHS].sort());
  });

  test('without a token only currencies and categories are sent', async () => {
    for (const item of CASES) {
      const { client, requests } = testClient(() => json(item.reply), { accessToken: () => null });
      if (NEEDS_NO_LOGIN.includes(item.documented)) {
        await item.run(client);
        assert.equal(requests.length, 1);
      } else {
        assert.equal((await rejectionOf(item.run(client))).kind, 'notLinked', item.documented);
        assert.equal(requests.length, 0, item.documented);
      }
    }
  });

  test('a success without what the call needs is unexpectedReply', async () => {
    for (const item of CASES) {
      const { client } = testClient(() => json({}));
      const error = await rejectionOf(item.run(client));
      assert.equal(error.kind, 'unexpectedReply', item.documented);
      assert.equal(error.mayHaveBeenApplied, item.method === 'POST', item.documented);
    }
  });
});

describe('replies', () => {
  test('success false is refused with the reasons', async () => {
    const { client } = testClient(() => json({ success: false, errors: { base: ['The user has a non-zero balance'] } }));
    const error = await rejectionOf(client.groups.removeUser(7, 2));
    assert.equal(error.kind, 'refused');
    assert.equal(error.splitwiseReason, 'The user has a non-zero balance');
    assert.equal(error.mayHaveBeenApplied, false);
  });

  test('a 200 with errors is refused', async () => {
    const { client } = testClient(() => json({ expenses: [], errors: { base: ['Cost is wrong'] } }));
    const error = await rejectionOf(client.expenses.update(1, { description: 'x' }));
    assert.deepEqual([error.kind, error.splitwiseReason], ['refused', 'Cost is wrong']);
  });

  test('createMany with nobody added is refused', async () => {
    for (const reply of [{ users: [], errors: { base: ['Nope'] } }, { errors: { base: ['Nope'] } }]) {
      const { client } = testClient(() => json(reply, 400));
      const error = await rejectionOf(client.friends.createMany([{ email: 'ravi@example.com' }]));
      assert.deepEqual([error.kind, error.splitwiseReason], ['refused', 'Nope']);
    }
  });

  test('createMany keeps who was added when the status says bad request', async () => {
    const { client } = testClient(() => json({ users: [{ id: 2 }], errors: { base: ['One failed'] } }, 400));
    assert.deepEqual(await client.friends.createMany([{ email: 'ravi@example.com' }]), { added: [{ id: 2 }], reasons: ['One failed'] });
  });

  test('createMany hides the token, keeps the status and does not trust an error status', async () => {
    const create = (reply: unknown, status = 200) => testClient(() => json(reply, status)).client.friends.createMany([{ email: 'ravi@example.com' }]);
    const refused = await rejectionOf(create({ users: [], errors: { base: [`Bad ${TOKEN}`] } }));
    assert.deepEqual([refused.kind, refused.status, refused.splitwiseReason], ['refused', 200, 'Bad [hidden]']);
    assert.ok(!refused.message.includes(TOKEN));
    assert.deepEqual((await create({ users: [{ id: 2 }], errors: { base: [`Bad ${TOKEN}`] } })).reasons, ['Bad [hidden]']);
    assert.equal((await rejectionOf(create({ users: [], success: false }))).kind, 'refused');
    assert.equal((await rejectionOf(create({ users: [{ id: 2 }] }, 500))).kind, 'down');
  });

  test('waits: jitter between half and all of the delay, and 2 seconds when limited without a hint', async () => {
    const waitsFor = async (status: number, random: number) => {
      const context = testClient(() => json({}, status), { random: () => random });
      await rejectionOf(context.client.groups.list());
      return context.waits;
    };
    assert.deepEqual(await waitsFor(500, 0), [250, 500]);
    assert.deepEqual(await waitsFor(500, 1), [500, 1000]);
    assert.deepEqual(await waitsFor(429, 0), [2000]);
  });

  test('a share by email needs both names', async () => {
    for (const person of [{ email: 'a@example.com', lastName: 'Rao' }, { email: 'a@example.com', firstName: 'Ravi' }]) {
      const { client, requests } = testClient(() => json({}));
      const shares = [{ person: person as never, paidInHundredths: 100, owedInHundredths: 100 }];
      assert.equal((await rejectionOf(client.expenses.create({ description: 'A', groupId: 7, costInHundredths: 100, shares }))).name, 'SplitwiseInputError');
      assert.equal(requests.length, 0);
    }
  });

  test('groups.get refuses another group', async () => {
    for (const id of [0, 8, undefined]) {
      const { client } = testClient(() => json({ group: { id, members: [] } }));
      assert.equal((await rejectionOf(client.groups.get(7))).kind, 'unexpectedReply');
    }
  });

  test('a time limit too long for a timer is refused', () => {
    for (const timeoutMs of [0, 2 ** 31]) assert.throws(() => testClient(() => json({}), { timeoutMs }), /timeoutMs/);
  });

  test('a timeout and a cancel both abort the real request, and nothing is left behind', async () => {
    const seen: AbortSignal[] = [];
    const fetch = (_url: string, init: RequestInit) => {
      seen.push(init.signal as AbortSignal);
      return new Promise<Response>(() => {});
    };
    const controller = new AbortController();
    let listenerCount = 0;
    const { signal } = controller;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((...input: Parameters<typeof add>) => ((listenerCount += 1), add(...input))) as typeof signal.addEventListener;
    signal.removeEventListener = ((...input: Parameters<typeof remove>) => ((listenerCount -= 1), remove(...input))) as typeof signal.removeEventListener;
    const slow = testClient(() => json({}), { fetch, timeoutMs: 20 });
    assert.equal((await rejectionOf(slow.client.expenses.delete(1, { signal }))).kind, 'timeout');
    const cancelled = rejectionOf(testClient(() => json({}), { fetch }).client.expenses.delete(1, { signal }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    assert.equal((await cancelled).kind, 'cancelled');
    assert.deepEqual(seen.map((requestSignal) => requestSignal.aborted), [true, true]);
    assert.equal(listenerCount, 0);
  });

  test('a wrapped updated user is read too', async () => {
    const { client } = testClient(() => json({ user: { id: 1 } }));
    assert.deepEqual(await client.users.update(1, { locale: 'en' }), { id: 1 });
  });

  test('a reply cannot replace an object prototype', async () => {
    const { client } = testClient(() => new Response('{"user":{"id":1,"__proto__":{"polluted":true}}}'));
    const user = (await client.users.getCurrent()) as unknown as Record<string, unknown>;
    assert.equal(user['polluted'], undefined);
    assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  });
});

describe('listAll', () => {
  const page = (...ids: number[]) => json({ expenses: ids.map((id) => ({ id })) });
  const collect = async (client: SplitwiseClient, limit?: number) => {
    const ids: number[] = [];
    for await (const expense of client.expenses.listAll(limit ? { limit } : {})) ids.push(expense.id);
    return ids;
  };

  test('pages by offset until an empty page, even after a short one', async () => {
    const pages = [page(1, 2), page(3), page(4, 4, 3), page()];
    const { client, requests } = testClient((_request, index) => pages[index]!);
    assert.deepEqual(await collect(client, 2), [1, 2, 3, 4]);
    assert.deepEqual(requests.map((request) => request.query['offset']), ['0', '2', '3', '6']);
    assert.equal(requests[0]?.query['limit'], '2');
  });

  test('a repeated page stops with unexpectedReply', async () => {
    const { client, requests } = testClient(() => page(1, 2));
    assert.equal((await rejectionOf(collect(client))).kind, 'unexpectedReply');
    assert.equal(requests.length, 2);
  });

  test('an empty account gives nothing', async () => {
    const { client } = testClient(() => page());
    assert.deepEqual(await collect(client), []);
  });
});

describe('input refused before sending', () => {
  const badCalls: [string, (client: SplitwiseClient) => Promise<unknown>][] = [
    ['zero id', (client) => client.users.get(0)],
    ['fractional id', (client) => client.expenses.get(1.5)],
    ['unsafe id', (client) => client.groups.get(2 ** 60)],
    ['path in an id', (client) => client.expenses.delete('1/../2' as unknown as number)],
    ['group 0 as a group', (client) => client.groups.get(0)],
    ['no user change', (client) => client.users.update(1, {})],
    ['blank group name', (client) => client.groups.create({ name: ' ' })],
    ['person without id or email', (client) => client.groups.create({ name: 'A', users: [{} as { userId: number }] })],
    ['addUser without a last name', (client) => client.groups.addUser(1, { email: 'a@example.com', firstName: 'A' } as never)],
    ['no friends', (client) => client.friends.createMany([])],
    ['friend without email', (client) => client.friends.create({ email: '' })],
    ['blank comment', (client) => client.comments.create(1, '  ')],
    ['bad filter date', (client) => client.expenses.list({ datedAfter: '2030-02-30' })],
    ['negative offset', (client) => client.expenses.list({ offset: -1 })],
    ['no expense change', (client) => client.expenses.update(1, {})],
    ['shares without cost', (client) => client.expenses.update(1, { shares: [] })],
    ['blank description', (client) => client.expenses.update(1, { description: '' })],
    ['equal split without a group', (client) => client.expenses.create({ description: 'a', groupId: 0, costInHundredths: 1, shouldSplitEqually: true })],
    ['unknown repeat interval', (client) => client.expenses.update(1, { repeatInterval: 'daily' as never })],
  ];
  for (const [name, run] of badCalls) {
    test(name, async () => {
      const { client, requests } = testClient(() => json({}));
      assert.equal((await rejectionOf(run(client))).name, 'SplitwiseInputError');
      assert.equal(requests.length, 0);
    });
  }

  test('an equal split sends split_equally', async () => {
    const { client, requests } = testClient(() => json({ expenses: [{ id: 1 }] }));
    await client.expenses.create({ description: 'a', groupId: 7, costInHundredths: 100, shouldSplitEqually: true });
    assert.deepEqual(requests[0]?.body, { cost: '1.00', description: 'a', group_id: 7, split_equally: true });
  });
});
