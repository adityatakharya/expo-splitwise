// Mistakes that are easy to make against this API, each named by what goes wrong.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { matchPeople } from '../src/match.ts';
import { sendExpense } from '../src/send.ts';
import { createLinkContext } from './link-context.ts';
import { json, rejectionOf, stalledBody, testClient } from './helpers.ts';

test('a first name is not paired with a member someone else matches by full name', () => {
  const rahul = { id: 1, firstName: 'Rahul', lastName: 'Sharma' };
  const both = matchPeople([{ personId: 'a', name: 'Rahul' }, { personId: 'b', name: 'Rahul Sharma' }], [rahul]);
  assert.deepEqual([...both.matched], [['b', 1]]);
  const twins = matchPeople([{ personId: 'a', name: 'Rahul' }, { personId: 'b', name: 'Rahul' }], [rahul]);
  assert.equal(twins.matched.size, 0);
});

test('a blank name is not paired with a member who has no first name', () => {
  const result = matchPeople([{ personId: 'a', name: '  ', email: '' }], [{ id: 1, firstName: '', email: '' }]);
  assert.equal(result.matched.size, 0);
});

test('a reply that stalls halfway is not waited for without end', async () => {
  const { client } = testClient(() => stalledBody(), { timeoutMs: 50 });
  assert.equal((await rejectionOf(client.expenses.delete(1))).kind, 'timeout');
});

test('an empty reply about the user does not save a link', async () => {
  const context = createLinkContext({ user: () => json({}) });
  const error = await rejectionOf(context.link.link());
  assert.equal(error.kind, 'unexpectedReply');
  assert.equal(await context.link.read(), null);
});

test('an empty reply about a group is not read as a group with nobody in it', async () => {
  for (const reply of [{}, { group: {} }, { group: { id: 7 } }]) {
    const { client } = testClient(() => json(reply));
    assert.equal((await rejectionOf(client.groups.get(7))).kind, 'unexpectedReply');
  }
});

test('an earlier expense is not missed among many, which would add it twice', async () => {
  const many = (from: number) => Array.from({ length: 100 }, (_, index) => ({ id: from + index }));
  const pages: Record<string, unknown[]> = { '0': many(1), '100': many(101), '200': [{ id: 999, details: 'order-10001' }] };
  const { client, requests } = testClient((request) =>
    request.path === 'get_expenses' ? json({ expenses: pages[request.query['offset']!] ?? [] }) : json({ expenses: [{ id: 999 }] }),
  );
  const shares = [{ person: { userId: 1 }, paidInHundredths: 1, owedInHundredths: 1 }];
  const result = await sendExpense(client, {
    reference: 'order-10001',
    expense: { description: 'a', date: '2030-01-01', groupId: 7, costInHundredths: 1, shares },
  });
  assert.deepEqual(result, { status: 'updated', expenseId: 999 });
  assert.ok(!requests.some((request) => request.path === 'create_expense'));
});

test('an expense the user cannot see is not reported as deleted', async () => {
  const { client } = testClient(() => json({}, 403));
  const shares = [{ person: { userId: 1 }, paidInHundredths: 1, owedInHundredths: 1 }];
  const result = await sendExpense(client, {
    reference: 'order-10001',
    savedExpenseId: 5,
    expense: { description: 'a', date: '2030-01-01', groupId: 7, costInHundredths: 1, shares },
  });
  assert.deepEqual(result, { status: 'notVisible' });
});

test('Splitwise being down or slow at the last step of linking is reported as that', async () => {
  for (const [kind, reply] of [
    ['down', () => json({}, 503)],
    ['timeout', () => stalledBody()],
  ] as const) {
    const atTokenStep = createLinkContext({ finish: () => json({ error: { code: kind, message: 'x' } }, 502) });
    assert.equal((await rejectionOf(atTokenStep.link.link())).kind, kind);
    const atUserStep = createLinkContext({ user: reply, timeoutMs: 50 });
    assert.equal((await rejectionOf(atUserStep.link.link())).kind, kind);
  }
});
