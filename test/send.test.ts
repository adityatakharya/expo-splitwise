import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { sendExpense, type SendableExpense, type SendExpenseInput } from '../src/send.ts';
import { json, rejectionOf, testClient, type SentRequest } from './helpers.ts';

const REFERENCE = 'order-10001';
const expense: SendableExpense = {
  description: 'Groceries',
  date: '2030-01-02T12:00:00Z',
  groupId: 7,
  costInHundredths: 200,
  shares: [{ person: { userId: 1 }, paidInHundredths: 200, owedInHundredths: 200 }],
};

type Splitwise = { saved?: () => Response; listed?: unknown[] };

function splitwise({ saved, listed = [] }: Splitwise = {}) {
  return (request: SentRequest) => {
    if (request.path.startsWith('get_expense/')) return saved ? saved() : json({ expense: { id: 50 } });
    if (request.path === 'get_expenses') return json({ expenses: request.query['offset'] === '0' ? listed : [] });
    return json({ expenses: [{ id: request.path === 'create_expense' ? 90 : Number(request.path.split('/')[1]) }], errors: {} });
  };
}

const send = (options: Splitwise, input: Partial<SendExpenseInput> = {}) => {
  const context = testClient(splitwise(options));
  return { ...context, result: sendExpense(context.client, { expense, reference: REFERENCE, ...input }) };
};
const paths = (requests: SentRequest[]) => requests.map((request) => request.path);

describe('sendExpense', () => {
  test('creates when the reference is not found, adding it as the last line', async () => {
    const { result, requests } = send({}, { expense: { ...expense, details: 'Milk\nBread\n' } });
    assert.deepEqual(await result, { status: 'created', expenseId: 90 });
    assert.deepEqual(paths(requests), ['get_expenses', 'get_expenses', 'create_expense']);
    assert.equal(requests.at(-1)?.body.details, `Milk\nBread\n${REFERENCE}`);
    assert.deepEqual(requests[0]?.query, {
      group_id: '7',
      dated_after: '2030-01-01T12:00:00.000Z',
      dated_before: '2030-01-03T12:00:00.000Z',
      limit: '100',
      offset: '0',
    });
  });

  test('then the whole account is searched, in case the group was changed', async () => {
    const context = testClient((request) => {
      if (request.path !== 'get_expenses') return splitwise()(request);
      const isElsewhere = request.query['group_id'] === undefined && request.query['offset'] === '0';
      return json({ expenses: isElsewhere ? [{ id: 5, group_id: 8, details: REFERENCE }] : [] });
    });
    assert.deepEqual(await sendExpense(context.client, { expense, reference: REFERENCE }), { status: 'updated', expenseId: 5 });
    assert.equal(context.requests.at(-1)?.body.group_id, 7);
  });

  test('outside a group the search names no group', async () => {
    const { result, requests } = send({}, { expense: { ...expense, groupId: 0 } });
    await result;
    assert.equal(requests[0]?.query['group_id'], undefined);
  });

  test('the reference is not added twice', async () => {
    const { result, requests } = send({}, { expense: { ...expense, details: `Milk\n${REFERENCE}` } });
    await result;
    assert.equal(requests.at(-1)?.body.details, `Milk\n${REFERENCE}`);
  });

  test('updates the expense that holds the reference as a whole line', async () => {
    const listed = [
      { id: 1, details: `${REFERENCE}2` },
      { id: 2, details: `see ${REFERENCE}` },
      { id: 3, details: REFERENCE, deleted_at: '2030-01-02T00:00:00Z' },
      { id: 4, details: null },
      { id: 5, details: `Milk\r\n${REFERENCE}\r\nmore` },
    ];
    const { result, requests } = send({ listed });
    assert.deepEqual(await result, { status: 'updated', expenseId: 5 });
    assert.equal(requests.at(-1)?.path, 'update_expense/5');
  });

  test('an expense deleted after a send whose id was lost is reported, and added again only when asked', async () => {
    const listed = [{ id: 3, details: REFERENCE, deleted_at: '2030-01-02T00:00:00Z' }];
    const first = send({ listed });
    assert.deepEqual(await first.result, { status: 'deleted' });
    assert.ok(first.requests.every((request) => request.method === 'GET'));
    const again = send({ listed }, { shouldAddAgain: true });
    assert.deepEqual(await again.result, { status: 'created', expenseId: 90 });
  });

  test('a deleted expense with another reference stops nothing', async () => {
    const listed = [{ id: 3, details: `${REFERENCE}2`, deleted_at: '2030-01-02T00:00:00Z' }];
    assert.deepEqual(await send({ listed }).result, { status: 'created', expenseId: 90 });
  });

  test('a saved id that is not an id is refused before anything is sent', async () => {
    for (const savedExpenseId of [0, -1, Number.NaN, '50' as unknown as number]) {
      const { result, requests } = send({}, { savedExpenseId });
      assert.equal((await rejectionOf(result)).code, 'badId');
      assert.equal(requests.length, 0);
    }
  });

  test('updates the saved expense without searching', async () => {
    const { result, requests } = send({}, { savedExpenseId: 50 });
    assert.deepEqual(await result, { status: 'updated', expenseId: 50 });
    assert.deepEqual(paths(requests), ['get_expense/50', 'update_expense/50']);
  });

  const deleted = () => json({ expense: { id: 50, deleted_at: '2030-01-02T00:00:00Z' } });
  for (const [name, saved, status] of [
    ['deleted', deleted, 'deleted'],
    ['not found', () => json({}, 404), 'notVisible'],
    ['forbidden', () => json({}, 403), 'notVisible'],
  ] as const) {
    test(`a saved expense that is ${name} is reported, and added again only when asked`, async () => {
      const first = send({ saved }, { savedExpenseId: 50 });
      assert.deepEqual(await first.result, { status });
      assert.deepEqual(paths(first.requests), ['get_expense/50']);
      const again = send({ saved }, { savedExpenseId: 50, shouldAddAgain: true });
      assert.deepEqual(await again.result, { status: 'created', expenseId: 90 });
      assert.deepEqual(paths(again.requests), ['get_expense/50', 'get_expenses', 'get_expenses', 'create_expense']);
    });
  }

  test('an unreadable saved expense or a failed search creates nothing', async () => {
    const broken = send({ saved: () => json({}, 500) }, { savedExpenseId: 50, shouldAddAgain: true });
    assert.equal((await rejectionOf(broken.result)).kind, 'down');
    assert.ok(!paths(broken.requests).includes('create_expense'));

    const { client, requests } = testClient(() => json({}, 500));
    assert.equal((await rejectionOf(sendExpense(client, { expense, reference: REFERENCE }))).kind, 'down');
    assert.ok(requests.every((request) => request.method === 'GET'));
  });

  test('the same reference twice at once is refused, and the hold is released', async () => {
    let shouldFail = true;
    const { client, requests } = testClient((request) => (shouldFail ? json({}, 404) : splitwise()(request)));
    const first = sendExpense(client, { expense, reference: REFERENCE });
    const second = sendExpense(client, { expense, reference: REFERENCE });
    assert.equal((await rejectionOf(second)).code, 'alreadySending');
    assert.equal((await rejectionOf(first)).kind, 'notFound');
    shouldFail = false;
    requests.length = 0;
    assert.equal((await sendExpense(client, { expense, reference: REFERENCE })).status, 'created');
    assert.equal((await sendExpense(client, { expense, reference: REFERENCE })).status, 'created');
  });

  test('a bad reference or expense sends nothing', async () => {
    const bad: Partial<SendExpenseInput>[] = [
      { reference: 'short' },
      { reference: 'x'.repeat(101) },
      { reference: ' order-10001' },
      { reference: 'order-10001 ' },
      { reference: 'order\n10001' },
      { reference: 'order/10001' },
      { expense: { ...expense, date: undefined as never } },
      { expense: { ...expense, costInHundredths: 199 } },
      { expense: { ...expense, shares: undefined, shouldSplitEqually: true } as never },
    ];
    for (const input of bad) {
      const { result, requests } = send({}, input);
      assert.equal((await rejectionOf(result)).name, 'SplitwiseInputError', JSON.stringify(input));
      assert.equal(requests.length, 0);
    }
    for (const reference of ['a'.repeat(8), 'a'.repeat(100), 'My bill #12: A.B_c-d']) {
      assert.equal((await send({}, { reference }).result).status, 'created');
    }
  });
});

describe('sendExpense after a create that got no answer', () => {
  /** Splitwise adds the expense, but its answer is lost; the expense shows up after `lateBy` waits. */
  function createLateSplitwise(lateBy: number) {
    const rows: { id: number; date: string; group: string; details: string; deleted_at?: string }[] = [];
    const waits: number[] = [];
    let isAnswerLost = true;
    const context = testClient(
      (request) => {
        if (request.path === 'create_expense') {
          rows.push({ id: rows.length + 1, date: request.body.date, group: String(request.body.group_id), details: request.body.details });
          if (!isAnswerLost) return json({ expenses: [{ id: rows.length }], errors: {} });
          isAnswerLost = false;
          return Promise.reject(new TypeError('connection lost'));
        }
        if (request.path !== 'get_expenses') return json({ expenses: [{ id: 1 }], errors: {} });
        const { group_id: group, dated_after: after = '', dated_before: before = '', offset } = request.query;
        const visible = waits.length < lateBy ? [] : rows.filter((row) => (!group || row.group === group) && Date.parse(row.date) >= Date.parse(after) && Date.parse(row.date) <= Date.parse(before));
        return json({ expenses: offset === '0' ? visible : [] });
      },
      { sleep: async (delayMs) => void waits.push(delayMs) },
    );
    return { ...context, rows, waits };
  }

  test('waits and looks again before creating', async () => {
    const late = createLateSplitwise(1);
    assert.equal((await rejectionOf(sendExpense(late.client, { expense, reference: REFERENCE }))).mayHaveBeenApplied, true);
    assert.deepEqual(await sendExpense(late.client, { expense, reference: REFERENCE }), { status: 'updated', expenseId: 1 });
    assert.deepEqual(late.waits, [5000]);
    assert.equal(late.rows.length, 1);
  });

  test('does not bring it back when the user deleted it before the retry', async () => {
    for (const lateBy of [0, 1]) {
      const late = createLateSplitwise(lateBy);
      await rejectionOf(sendExpense(late.client, { expense, reference: REFERENCE }));
      late.rows[0]!.deleted_at = '2030-01-02T13:00:00Z';
      assert.deepEqual(await sendExpense(late.client, { expense, reference: REFERENCE }), { status: 'deleted' });
      assert.equal(late.rows.length, 1);
    }
  });

  test('finds it although the app moved the date and the group', async () => {
    const late = createLateSplitwise(0);
    await rejectionOf(sendExpense(late.client, { expense, reference: REFERENCE }));
    const moved = { ...expense, groupId: 8, date: '2030-01-09T12:00:00Z' };
    assert.equal((await sendExpense(late.client, { expense: moved, reference: REFERENCE })).status, 'updated');
    assert.equal(late.rows.length, 1);
  });

  test('an expense that was added is found again although the app lost its id and moved the date', async () => {
    const late = createLateSplitwise(0);
    await rejectionOf(sendExpense(late.client, { expense, reference: REFERENCE }));
    await sendExpense(late.client, { expense, reference: REFERENCE });
    const moved = { ...expense, date: '2030-01-09T12:00:00Z' };
    assert.equal((await sendExpense(late.client, { expense: moved, reference: REFERENCE })).status, 'updated');
    assert.equal(late.rows.length, 1);
    assert.deepEqual(late.waits, []);
  });

  test('a clear refusal causes no wait', async () => {
    let isRefused = true;
    const { client, waits } = testClient((request) => (request.path === 'create_expense' && isRefused ? json({ errors: { base: ['No'] } }) : splitwise()(request)));
    await rejectionOf(sendExpense(client, { expense, reference: REFERENCE }));
    isRefused = false;
    assert.equal((await sendExpense(client, { expense, reference: REFERENCE })).status, 'created');
    assert.deepEqual(waits, []);
  });

  test('cancelling stops the search and the create', async () => {
    for (const stopAt of ['get_expenses', 'create_expense']) {
      const controller = new AbortController();
      const context = testClient((request) => {
        if (request.path === stopAt) {
          controller.abort();
          return new Promise<Response>(() => {});
        }
        return splitwise()(request);
      });
      const error = await rejectionOf(sendExpense(context.client, { expense, reference: REFERENCE, signal: controller.signal }));
      assert.equal(error.kind, 'cancelled', stopAt);
      assert.equal(error.mayHaveBeenApplied, stopAt === 'create_expense');
      assert.equal(context.requests.at(-1)?.path, stopAt);
    }
  });
});
