import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { SplitwiseClient } from '../src/client.ts';
import { isSplitwiseError, SplitwiseError, splitwiseReasonsOf } from '../src/errors.ts';
import { retryAfterMsOf } from '../src/internal/retry-after.ts';
import { json, neverAnswers, rejectionOf, stalledBody, testClient, TOKEN } from './helpers.ts';

const read = (client: SplitwiseClient, signal?: AbortSignal) => client.users.getCurrent({ signal });
const write = (client: SplitwiseClient, signal?: AbortSignal) => client.expenses.delete(1, { signal });
const SHORT_LIMIT_MS = 50;

type Kind = {
  kind: string;
  reply: () => Response | Promise<Response>;
  readRequests: number;
  isWriteUncertain: boolean;
};

const KINDS: Kind[] = [
  { kind: 'accessEnded', reply: () => json({ error: 'Invalid API request: you are not logged in' }, 401), readRequests: 1, isWriteUncertain: false },
  { kind: 'forbidden', reply: () => json({ errors: { base: ['No permission'] } }, 403), readRequests: 1, isWriteUncertain: false },
  { kind: 'notFound', reply: () => json({ errors: { base: ['record not found'] } }, 404), readRequests: 1, isWriteUncertain: false },
  { kind: 'busy', reply: () => json({}, 429), readRequests: 2, isWriteUncertain: false },
  { kind: 'down', reply: () => new Response('<html>Bad gateway</html>', { status: 502 }), readRequests: 3, isWriteUncertain: true },
  { kind: 'refused', reply: () => json({ errors: { base: ['bad'] } }, 400), readRequests: 1, isWriteUncertain: false },
  { kind: 'refused', reply: () => json({ success: false, errors: ['bad'] }), readRequests: 1, isWriteUncertain: false },
  { kind: 'timeout', reply: neverAnswers, readRequests: 3, isWriteUncertain: true },
  { kind: 'timeout', reply: () => stalledBody(), readRequests: 3, isWriteUncertain: true },
  { kind: 'unreachable', reply: () => Promise.reject(new TypeError('Network request failed')), readRequests: 3, isWriteUncertain: true },
  { kind: 'unexpectedReply', reply: () => new Response('<html>Sign in</html>'), readRequests: 1, isWriteUncertain: true },
  { kind: 'unexpectedReply', reply: () => new Response(null, { status: 204 }), readRequests: 1, isWriteUncertain: true },
  { kind: 'unexpectedReply', reply: () => new Response(''), readRequests: 1, isWriteUncertain: true },
  { kind: 'unexpectedReply', reply: () => json([1]), readRequests: 1, isWriteUncertain: true },
];

describe('every error kind, for a read and a write', () => {
  KINDS.forEach(({ kind, reply, readRequests, isWriteUncertain }, index) => {
    test(`${index}: ${kind} on a read`, async () => {
      const { client, requests } = testClient(reply, { timeoutMs: SHORT_LIMIT_MS });
      const error = await rejectionOf(read(client));
      assert.equal(error.kind, kind);
      assert.equal(error.mayHaveBeenApplied, false);
      assert.equal(requests.length, readRequests);
    });

    test(`${index}: ${kind} on a write is sent once`, async () => {
      const { client, requests, waits } = testClient(reply, { timeoutMs: SHORT_LIMIT_MS });
      const error = await rejectionOf(write(client));
      assert.equal(error.kind, kind);
      assert.equal(error.mayHaveBeenApplied, isWriteUncertain);
      assert.equal(requests.length, 1);
      assert.deepEqual(waits, []);
    });
  });

  test('notLinked sends nothing', async () => {
    for (const run of [read, write]) {
      const { client, requests } = testClient(() => json({}), { accessToken: '' });
      const error = await rejectionOf(run(client));
      assert.deepEqual([error.kind, error.mayHaveBeenApplied, requests.length], ['notLinked', false, 0]);
    }
  });

  test('an already aborted signal sends nothing', async () => {
    for (const run of [read, write]) {
      const { client, requests } = testClient(() => json({}));
      const error = await rejectionOf(run(client, AbortSignal.abort()));
      assert.deepEqual([error.kind, error.mayHaveBeenApplied, requests.length], ['cancelled', false, 0]);
    }
  });

  test('cancelling after sending', async () => {
    for (const [run, isUncertain] of [[read, false], [write, true]] as const) {
      const controller = new AbortController();
      const { client, requests } = testClient(() => {
        queueMicrotask(() => controller.abort());
        return neverAnswers();
      });
      const error = await rejectionOf(run(client, controller.signal));
      assert.deepEqual([error.kind, error.mayHaveBeenApplied, requests.length], ['cancelled', isUncertain, 1]);
    }
  });

  test('cancelling ends a retry wait at once', async () => {
    const controller = new AbortController();
    const { client, requests } = testClient(() => json({}, 500), {
      sleep: () => {
        queueMicrotask(() => controller.abort());
        return new Promise<void>(() => {});
      },
    });
    assert.equal((await rejectionOf(read(client, controller.signal))).kind, 'cancelled');
    assert.equal(requests.length, 1);
  });

  test('cancelling ends the default wait and clears its timer', async () => {
    const controller = new AbortController();
    const { client } = testClient(() => json({}, 429, { 'Retry-After': '9' }), { sleep: undefined as never });
    setTimeout(() => controller.abort(), 10);
    assert.equal((await rejectionOf(read(client, controller.signal))).kind, 'cancelled');
  });
});

describe('retries', () => {
  test('waits grow and a later success is returned', async () => {
    const { client, waits } = testClient((_request, index) => (index < 2 ? json({}, 503) : json({ user: { id: 1 } })));
    assert.deepEqual(await read(client), { id: 1 });
    assert.deepEqual(waits, [250, 500]);
  });

  test('busy waits what Splitwise asks, once', async () => {
    const { client, waits, requests } = testClient(() => json({}, 429, { 'Retry-After': '3' }));
    const error = await rejectionOf(read(client));
    assert.deepEqual([error.retryAfterMs, waits, requests.length], [3000, [3000], 2]);
  });

  test('busy with a long wait is thrown at once', async () => {
    const { client, waits, requests } = testClient(() => json({}, 429, { 'Retry-After': '60' }));
    const error = await rejectionOf(read(client));
    assert.deepEqual([error.retryAfterMs, waits, requests.length], [60_000, [], 1]);
  });

  test('Retry-After is read from seconds or a date, and garbage is ignored', () => {
    const now = Date.parse('2030-01-01T00:00:00Z');
    assert.equal(retryAfterMsOf('5', now), 5000);
    assert.equal(retryAfterMsOf('Tue, 01 Jan 2030 00:00:30 GMT', now), 30_000);
    assert.equal(retryAfterMsOf('Tue, 01 Jan 2029 00:00:00 GMT', now), 0);
    for (const garbage of [null, '', '-5', '1.5', 'soon', '9'.repeat(30)]) assert.equal(retryAfterMsOf(garbage, now), undefined, String(garbage));
  });
});

describe('access ending', () => {
  test('tells the app once with the refused token', async () => {
    const refused: string[] = [];
    const { client } = testClient(() => json({}, 401), { onAccessEnded: (token) => void refused.push(token) });
    assert.equal((await rejectionOf(read(client))).kind, 'accessEnded');
    assert.deepEqual(refused, [TOKEN]);
  });

  test('a failing callback does not hide the error', async () => {
    const { client } = testClient(() => json({}, 401), {
      onAccessEnded: async () => {
        throw new Error('storage broke');
      },
    });
    assert.equal((await rejectionOf(write(client))).kind, 'accessEnded');
  });
});

describe('secrets and shared recognition', () => {
  const everything = (error: any) => `${error.message} ${error.stack} ${error.splitwiseReason} ${error.cause?.message} ${error.cause?.stack} ${JSON.stringify(error)}`;

  test('the token never appears in an error', async () => {
    const replies = [
      () => Promise.reject(new TypeError(`Invalid header value "Bearer ${TOKEN}"`, { cause: new Error(TOKEN) })),
      () => json({ error: `token ${TOKEN} is not valid` }, 401),
    ];
    for (const reply of replies) {
      const { client } = testClient(reply);
      const error = await rejectionOf(write(client));
      assert.ok(!everything(error).includes(TOKEN));
      assert.equal(error.cause?.cause, undefined);
    }
  });

  test('a new password never appears in an error', async () => {
    const { client } = testClient(() => json({ errors: { password: ['hunter2secret is too short'] } }));
    const error = await rejectionOf(client.users.update(1, { password: 'hunter2secret' }));
    assert.ok(!everything(error).includes('hunter2secret'));
  });

  test('a token with a line break is refused without being repeated', async () => {
    const { client, requests } = testClient(() => json({}), { accessToken: 'abc\ndef' });
    const error = await rejectionOf(read(client));
    assert.equal(error.code, 'badAccessToken');
    assert.ok(!error.message.includes('abc'));
    assert.equal(requests.length, 0);
  });

  test('an error from another copy of the package is recognised', () => {
    const copy = { [Symbol.for('expo-splitwise.SplitwiseError')]: true, kind: 'down' };
    assert.ok(isSplitwiseError(copy, 'down'));
    assert.ok(!isSplitwiseError(copy, 'busy'));
    assert.ok(isSplitwiseError(new SplitwiseError('busy', 'x')));
    assert.ok(!isSplitwiseError(new Error('x')));
    assert.ok(!isSplitwiseError(null));
  });

  test('reasons are read from every shape', () => {
    assert.deepEqual(splitwiseReasonsOf({ errors: 'one' }), ['one']);
    assert.deepEqual(splitwiseReasonsOf({ errors: ['one', ' ', null] }), ['one']);
    assert.deepEqual(splitwiseReasonsOf({ errors: { base: ['one'], cost: { deep: ['two', {}] } }, error: 'three' }), ['one', 'two', 'three']);
    for (const empty of [{}, null, 'x', { errors: {} }, { errors: [] }, { errors: null }, { error: { a: 1 } }]) {
      assert.deepEqual(splitwiseReasonsOf(empty), []);
    }
  });
});
