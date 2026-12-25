import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';

import { createSplitwiseClient, type CallEvent } from '../src/client.ts';
import { sendExpense, type SendableExpense } from '../src/send.ts';
import { paymentShares } from '../src/index.ts';
import { createWebSignIn, fetchOwnerToken, fetchUserToken } from '../src/server/index.ts';
import { equalShares } from '../src/shares.ts';
import { fakeFetch, json, neverAnswers, rejectionOf, testClient, TOKEN, type SentRequest } from './helpers.ts';
import { createLinkContext } from './link-context.ts';

const SHARES = [
  { person: { userId: 1 }, paidInHundredths: 500, owedInHundredths: 0 },
  { person: { userId: 2 }, paidInHundredths: 0, owedInHundredths: 500 },
];
const SHARE_FIELDS = {
  users__0__user_id: 1,
  users__0__paid_share: '5.00',
  users__0__owed_share: '0.00',
  users__1__user_id: 2,
  users__1__paid_share: '0.00',
  users__1__owed_share: '5.00',
};
/** For a payment or a debt, whoever owes is listed before whoever paid. */
const TWO_PEOPLE_FIELDS = {
  users__0__user_id: 2,
  users__0__paid_share: '0.00',
  users__0__owed_share: '5.00',
  users__1__user_id: 1,
  users__1__paid_share: '5.00',
  users__1__owed_share: '0.00',
};
const EXPENSE: SendableExpense = { description: 'Taxi', date: '2030-01-02', groupId: 0, costInHundredths: 500, shares: SHARES };
const PHOTO = { uri: 'file:///photos/receipt.jpg', name: 'receipt.jpg', type: 'image/jpeg' };
const SLOW_LIMIT_MS = 20;

const saved = () => json({ expenses: [{ id: 90 }], errors: {} });
const formOf = (request: SentRequest | undefined) => Object.fromEntries((request!.sentBody as FormData).entries());

/** Node's FormData turns a `{ uri, name, type }` value into text, so what append is given is recorded instead. */
async function withRecordingFormData(run: (appended: [string, unknown][]) => Promise<void>) {
  const original = globalThis.FormData;
  const appended: [string, unknown][] = [];
  globalThis.FormData = class {
    append(name: string, value: unknown) {
      appended.push([name, value]);
    }
  } as unknown as typeof FormData;
  try {
    await run(appended);
  } finally {
    globalThis.FormData = original;
  }
}

describe('receipt', () => {
  test('a File is sent as multipart, with every other field as text and no Content-Type', async () => {
    const { client, requests } = testClient(saved);
    await client.expenses.create({ ...EXPENSE, receipt: new File(['abc'], 'bill.pdf', { type: 'application/pdf' }) });
    assert.equal(requests[0]?.path, 'create_expense');
    assert.equal(requests[0]?.method, 'POST');
    assert.equal(requests[0]?.headers['content-type'], undefined);
    const { receipt, ...fields } = formOf(requests[0]);
    assert.equal((receipt as File).name, 'bill.pdf');
    assert.equal(await (receipt as File).text(), 'abc');
    assert.deepEqual(fields, {
      cost: '5.00',
      description: 'Taxi',
      group_id: '0',
      date: '2030-01-02',
      ...Object.fromEntries(Object.entries(SHARE_FIELDS).map(([name, value]) => [name, String(value)])),
    });
  });

  test('true is sent as text, and a receipt alone is a change', async () => {
    const { client, requests } = testClient(saved);
    await client.expenses.create({ description: 'Taxi', groupId: 7, costInHundredths: 500, shouldSplitEqually: true, receipt: new Blob(['x'], { type: 'image/png' }) });
    assert.equal(formOf(requests[0])['split_equally'], 'true');
    await client.expenses.update(90, { receipt: new Blob(['x'], { type: 'image/png' }) });
    assert.equal(requests[1]?.path, 'update_expense/90');
    assert.deepEqual(Object.keys(formOf(requests[1])), ['receipt']);
  });

  test('the React Native form is handed to FormData untouched', async () => {
    await withRecordingFormData(async (appended) => {
      const { client } = testClient(saved);
      await client.expenses.update(90, { description: 'Cab', receipt: PHOTO });
      assert.deepEqual(appended, [['description', 'Cab'], ['receipt', PHOTO]]);
    });
  });

  test('without a receipt the body is JSON', async () => {
    const { client, requests } = testClient(saved);
    await client.expenses.create(EXPENSE);
    assert.equal(requests[0]?.headers['content-type'], 'application/json');
    assert.deepEqual(requests[0]?.body, { cost: '5.00', description: 'Taxi', group_id: 0, date: '2030-01-02', ...SHARE_FIELDS });
  });

  test('an unusable receipt is refused before anything is sent', async () => {
    const bad = [new Blob([]), null, 'receipt.jpg', {}, { ...PHOTO, uri: ' ' }, { ...PHOTO, name: '' }, { ...PHOTO, type: '' }, { ...PHOTO, type: 'text/plain' }, { ...PHOTO, type: 'application/pdfx' }];
    const { client, requests } = testClient(saved);
    for (const receipt of bad as any[]) {
      for (const call of [() => client.expenses.create({ ...EXPENSE, receipt }), () => client.expenses.update(90, { receipt }), () => sendExpense(client, { expense: { ...EXPENSE, receipt }, reference: 'order-10001' })]) {
        assert.equal((await rejectionOf(call())).code, 'badReceipt', JSON.stringify(receipt));
      }
    }
    assert.equal(requests.length, 0);
  });

  test('a HEIC photo is refused by its type or its name, before anything is sent', async () => {
    const heicPhotos = [
      new Blob(['x'], { type: 'image/heic' }),
      new Blob(['x'], { type: 'image/heif' }),
      new File(['x'], 'photo.HEIC'),
      { ...PHOTO, type: 'image/heic' },
      { ...PHOTO, name: 'photo.heic' },
    ];
    const { client, requests } = testClient(saved);
    for (const receipt of heicPhotos) {
      const error = await rejectionOf(client.expenses.update(90, { receipt }));
      assert.equal(error.code, 'badReceipt');
      assert.match(error.message, /HEIC/);
    }
    assert.equal(requests.length, 0);
  });

  test('a write that times out is sent once and may have been applied', async () => {
    const { client, requests } = testClient(neverAnswers);
    const error = await rejectionOf(client.expenses.create({ ...EXPENSE, receipt: new Blob(['x'], { type: 'image/png' }) }, { timeoutMs: SLOW_LIMIT_MS }));
    assert.equal(error.kind, 'timeout');
    assert.equal(error.mayHaveBeenApplied, true);
    assert.equal(requests.length, 1);
  });
});

describe('time limit per call', () => {
  test('replaces the client limit, for calls with and without a login', async () => {
    const { client } = testClient(neverAnswers, { maxReadRetries: 0 });
    assert.equal((await rejectionOf(client.users.getCurrent({ timeoutMs: SLOW_LIMIT_MS }))).kind, 'timeout');
    assert.equal((await rejectionOf(client.currencies.list({ timeoutMs: SLOW_LIMIT_MS }))).kind, 'timeout');
  });

  test('a bad one is refused before anything is sent', async () => {
    const { client, requests } = testClient(saved);
    for (const timeoutMs of [0, -1, 1.5, 2 ** 31]) {
      assert.equal((await rejectionOf(client.expenses.create(EXPENSE, { timeoutMs }))).code, 'badNumber');
      assert.equal((await rejectionOf(client.categories.list({ timeoutMs }))).code, 'badNumber');
      assert.equal((await rejectionOf(sendExpense(client, { expense: EXPENSE, reference: 'order-10001', timeoutMs }))).code, 'badNumber');
    }
    assert.equal(requests.length, 0);
  });
});

describe('payments and debts', () => {
  test('a payment is paid by the payer and owed by the receiver, outside any group', async () => {
    const { client, requests } = testClient(saved);
    assert.deepEqual(await client.expenses.recordPayment({ fromUserId: 1, toUserId: 2, amountInHundredths: 500 }), { id: 90 });
    assert.equal(requests[0]?.path, 'create_expense');
    assert.deepEqual(requests[0]?.body, { cost: '5.00', description: 'Payment', group_id: 0, payment: true, ...TWO_PEOPLE_FIELDS });
  });

  test('a payment carries its group, currency, date and notes', async () => {
    const { client, requests } = testClient(saved);
    await client.expenses.recordPayment({ fromUserId: 1, toUserId: 2, amountInHundredths: 500, groupId: 7, currencyCode: 'INR', date: '2030-01-02', details: 'Cash' });
    assert.deepEqual(requests[0]?.body, { cost: '5.00', description: 'Payment', group_id: 7, payment: true, currency_code: 'INR', date: '2030-01-02', details: 'Cash', ...TWO_PEOPLE_FIELDS });
  });

  test('a payment can have its own description', async () => {
    const { client, requests } = testClient(saved);
    await client.expenses.recordPayment({ fromUserId: 1, toUserId: 2, amountInHundredths: 500, description: 'Pago' });
    assert.equal(requests[0]?.body.description, 'Pago');
  });

  test('a debt is an ordinary expense', async () => {
    const { client, requests } = testClient(saved);
    await client.expenses.createDebt({ owedToUserId: 1, owedByUserId: 2, amountInHundredths: 500, description: 'Taxi' });
    assert.deepEqual(requests[0]?.body, { cost: '5.00', description: 'Taxi', group_id: 0, ...TWO_PEOPLE_FIELDS });
  });

  test('the same person, no amount and bad ids are refused', async () => {
    const { client, requests } = testClient(saved);
    const payment = { fromUserId: 1, toUserId: 2, amountInHundredths: 500 };
    for (const [changes, code] of [[{ toUserId: 1 }, 'duplicatePerson'], [{ amountInHundredths: 0 }, 'badAmount'], [{ amountInHundredths: 1.5 }, 'badAmount'], [{ fromUserId: 0 }, 'badId']] as const) {
      assert.equal((await rejectionOf(client.expenses.recordPayment({ ...payment, ...changes }))).code, code);
    }
    assert.equal((await rejectionOf(client.expenses.createDebt({ owedToUserId: 1, owedByUserId: 1, amountInHundredths: 500, description: 'Taxi' }))).code, 'duplicatePerson');
    assert.equal((await rejectionOf(client.expenses.createDebt(null as any))).code, 'badShares');
    assert.equal((await rejectionOf(client.expenses.recordPayment(undefined as any))).code, 'badShares');
    assert.equal(requests.length, 0);
  });
});

describe('sendExpense with a receipt and with a payment', () => {
  const REFERENCE = 'order-10001';
  const variants = [
    { name: 'receipt', expense: { ...EXPENSE, receipt: new Blob(['x'], { type: 'image/png' }) }, fieldsOf: formOf, check: (fields: any) => assert.ok(fields.receipt) },
    { name: 'payment', expense: { ...EXPENSE, isPayment: true as const }, fieldsOf: (request: SentRequest) => request.body, check: (fields: any) => assert.equal(fields.payment, true) },
  ];
  const listing = (listed: unknown[]) => (request: SentRequest) =>
    request.path === 'get_expenses' ? json({ expenses: request.query['offset'] === '0' ? listed : [] }) : saved();

  for (const { name, expense, fieldsOf, check } of variants) {
    test(`${name}: created, then found by its reference and updated`, async () => {
      for (const [listed, path, status] of [[[], 'create_expense', 'created'], [[{ id: 90, details: REFERENCE }], 'update_expense/90', 'updated']] as const) {
        const { client, requests } = testClient(listing([...listed]));
        assert.deepEqual(await sendExpense(client, { expense, reference: REFERENCE }), { status, expenseId: 90 });
        assert.equal(requests.at(-1)?.path, path);
        check(fieldsOf(requests.at(-1)!));
      }
    });

    test(`${name}: a send that timed out is looked for again, then retried`, async () => {
      let createCount = 0;
      const { client, requests, waits } = testClient((request) => {
        if (request.path === 'get_expenses') return json({ expenses: [] });
        createCount += 1;
        return createCount === 1 ? neverAnswers() : saved();
      });
      const input = { expense, reference: REFERENCE, timeoutMs: SLOW_LIMIT_MS };
      const error = await rejectionOf(sendExpense(client, input));
      assert.equal(error.mayHaveBeenApplied, true);
      assert.deepEqual(await sendExpense(client, input), { status: 'created', expenseId: 90 });
      assert.equal(requests.filter((request) => request.path === 'create_expense').length, 2);
      assert.equal(waits.length, 1);
    });
  }

  test('its time limit is for the write, not for the search', async () => {
    const reply = (text: unknown) => new Promise<Response>((resolve) => setTimeout(() => resolve(json(text)), SLOW_LIMIT_MS * 2));
    const { client } = testClient((request) => (request.path === 'get_expenses' ? reply({ expenses: [] }) : reply({ expenses: [{ id: 90 }] })));
    const error = await rejectionOf(sendExpense(client, { expense: EXPENSE, reference: REFERENCE, timeoutMs: SLOW_LIMIT_MS }));
    assert.equal(error.kind, 'timeout');
    assert.equal(error.mayHaveBeenApplied, true);
  });
});

describe('client.request', () => {
  test('sends the method, path, query and body, and gives camelCase', async () => {
    const { client, requests } = testClient(() => json({ main_data: { user_id: 1 } }));
    assert.deepEqual(await client.request({ method: 'GET', path: 'get_main_data', query: { no_expenses: true, limit: 2, skipped: undefined } }), { mainData: { userId: 1 } });
    assert.deepEqual([requests[0]?.method, requests[0]?.path, requests[0]?.query], ['GET', 'get_main_data', { no_expenses: 'true', limit: '2' }]);
    await client.request({ method: 'POST', path: 'some_action', body: { input: 'some text', isDraft: false } });
    assert.deepEqual([requests[1]?.method, requests[1]?.path, requests[1]?.body], ['POST', 'some_action', { input: 'some text', isDraft: false }]);
    await client.request({ method: 'GET', path: 'get_user/1' });
    assert.equal(requests[2]?.path, 'get_user/1');
  });

  test('only a GET is retried, and a refusal is noticed', async () => {
    const down = testClient(() => json({}, 500));
    await rejectionOf(down.client.request({ method: 'GET', path: 'test' }));
    assert.equal(down.requests.length, 3);
    const error = await rejectionOf(down.client.request({ method: 'POST', path: 'test' }));
    assert.equal(error.mayHaveBeenApplied, true);
    assert.equal(down.requests.length, 4);
    const refusing = testClient(() => json({ errors: { base: ['no'] } }));
    assert.equal((await rejectionOf(refusing.client.request({ method: 'POST', path: 'test' }))).kind, 'refused');
  });

  test('refuses anything that could leave the API or cannot be sent, sending nothing', async () => {
    const { client, requests } = testClient(saved);
    const paths = ['../x', '//evil.example', 'get_user/1?x=1', 'https://evil.example', '', 'get_user\n', 'get\nuser', 'get_user/1/2', 'get_user/abc', 5];
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    const bad = [
      ...paths.map((path) => ({ method: 'GET', path })),
      { method: 'DELETE', path: 'test' },
      { method: 'GET', path: 'test', body: {} },
      { method: 'POST', path: 'test', body: 'text' },
      { method: 'POST', path: 'test', body: circular },
      { method: 'POST', path: 'test', body: { amount: 1n } },
      { method: 'GET', path: 'test', query: { name: '\ud800' } },
      { method: 'GET', path: 'test', query: { list: [1] } },
      { method: 'GET', path: 'test', query: 'a=1' },
      undefined,
    ];
    for (const request of bad as any[]) assert.equal((await rejectionOf(client.request(request))).code, 'badRequest');
    assert.equal(requests.length, 0);
  });
});

describe('observing calls', () => {
  test('one event per attempt, without query, body or token', async () => {
    const events: CallEvent[] = [];
    let attempt = 0;
    const { client } = testClient(() => (++attempt === 1 ? json({}, 503) : json({ expenses: [] })), { onCall: (event) => events.push(event) });
    await client.expenses.list({ groupId: 7 });
    assert.deepEqual(events.map(({ durationMs, ...event }) => (assert.ok(durationMs >= 0), event)), [
      { method: 'GET', path: 'get_expenses', attempt: 1, status: 503, errorKind: 'down' },
      { method: 'GET', path: 'get_expenses', attempt: 2, status: 200 },
    ]);
  });

  test('an attempt with no answer has no status, and a call that sends nothing has no event', async () => {
    const events: CallEvent[] = [];
    const { client } = testClient(neverAnswers, { onCall: (event) => events.push(event), maxReadRetries: 0 });
    await rejectionOf(client.users.getCurrent({ timeoutMs: SLOW_LIMIT_MS }));
    await rejectionOf(client.users.getCurrent({ signal: AbortSignal.abort() }));
    assert.equal(events.length, 1);
    assert.equal(events[0]?.errorKind, 'timeout');
    assert.equal('status' in events[0]!, false);
  });

  test('a hook that throws, rejects or never settles changes nothing', async () => {
    const hooks = [
      () => {
        throw new Error('broken');
      },
      () => Promise.reject(new Error('broken')),
      () => new Promise(() => {}),
    ];
    for (const onCall of hooks) {
      const { client } = testClient(() => json({ user: { id: 1 } }), { onCall });
      assert.deepEqual(await client.users.getCurrent(), { id: 1 });
    }
  });

  test('no token, password, secret field or query appears in an event or an error', async () => {
    const secrets = ['hunter2-password', 'client-secret-value', 'private words', 'private%20words', TOKEN];
    const events: CallEvent[] = [];
    // Both a network library and Splitwise may repeat what they were given.
    const sentTextOf = (request: SentRequest) => `${request.url} ${request.headers['authorization']} ${JSON.stringify(request.body)}`;
    const failing = (request: SentRequest) => {
      throw new TypeError(`could not send ${sentTextOf(request)} private words`);
    };
    const echoing = (request: SentRequest) => json({ error: `bad ${sentTextOf(request)} private words` }, 400);
    for (const handler of [failing, echoing]) {
      const { client } = testClient(handler, { onCall: (event) => events.push(event) });
      const query = { q: 'private words' };
      const calls = [
        () => client.users.update(1, { password: 'hunter2-password' }),
        () => client.request({ method: 'GET', path: 'test', query }),
        () => client.request({ method: 'POST', path: 'test', query, body: { client_secret: 'client-secret-value', password: 'hunter2-password' } }),
      ];
      for (const call of calls) {
        const error = await rejectionOf(call());
        const shown = `${error.message} ${error.splitwiseReason} ${error.cause?.message} ${error.stack}`;
        // users.update carries no query, so the words its handler adds are not a secret of that call.
        const carried = shown.includes('update_user') ? secrets.filter((secret) => !secret.startsWith('private')) : secrets;
        for (const secret of carried) assert.ok(!shown.includes(secret), `${secret} in ${shown}`);
      }
    }
    const shownEvents = JSON.stringify(events);
    for (const secret of [...secrets, 'private']) assert.ok(!shownEvents.includes(secret), shownEvents);
  });
});

describe('retry count', () => {
  test('sets how often a read is retried, and never a write', async () => {
    for (const [maxReadRetries, readCount] of [[0, 1], [1, 2], [2, 3], [5, 6]] as const) {
      const { client, requests } = testClient(() => json({}, 500), { maxReadRetries });
      await rejectionOf(client.users.getCurrent());
      assert.equal(requests.length, readCount);
      await rejectionOf(client.expenses.delete(1));
      assert.equal(requests.length, readCount + 1);
    }
  });

  test('0 also turns off the retry when limited', async () => {
    for (const [maxReadRetries, readCount] of [[0, 1], [5, 2]] as const) {
      const { client, requests } = testClient(() => json({}, 429), { maxReadRetries });
      await rejectionOf(client.users.getCurrent());
      assert.equal(requests.length, readCount);
    }
  });

  test('refuses a number outside 0 to 5', () => {
    for (const maxReadRetries of [-1, 6, 1.5, Number.NaN]) {
      assert.throws(() => createSplitwiseClient({ accessToken: TOKEN, maxReadRetries }), { code: 'badNumber' });
    }
  });
});

describe('the owner token', () => {
  const credentials = { clientId: 'app-id', clientSecret: 'top-secret/value' };
  const ownerToken = (handler: () => Response | Promise<Response>) => {
    const fake = fakeFetch(handler);
    return { requests: fake.requests, token: fetchOwnerToken({ ...credentials, fetch: fake.fetch, timeoutMs: SLOW_LIMIT_MS }) };
  };

  test('asks for the client credentials grant', async () => {
    const { token, requests } = ownerToken(() => json({ access_token: 'owner-token', token_type: 'bearer' }));
    assert.equal(await token, 'owner-token');
    assert.equal(requests[0]?.url, 'https://secure.splitwise.com/oauth/token');
    assert.equal(requests[0]?.method, 'POST');
    assert.equal(requests[0]?.headers['content-type'], 'application/x-www-form-urlencoded');
    assert.deepEqual(requests[0]?.body, { grant_type: 'client_credentials', client_id: 'app-id', client_secret: 'top-secret/value' });
  });

  test('each failure has its kind, and none shows the secret', async () => {
    const echo = { error_description: 'x', error: `top-secret/value top-secret%2Fvalue` };
    const cases: [() => Response | Promise<Response>, string][] = [
      [() => json({ error: 'invalid_client' }, 401), 'refused'],
      [() => json(echo, 400), 'refused'],
      [() => json({}, 404), 'refused'],
      [() => json({}, 429, { 'Retry-After': '3' }), 'busy'],
      [() => json(echo, 502), 'down'],
      [() => json({}), 'unexpectedReply'],
      [neverAnswers, 'timeout'],
      [() => Promise.reject(new Error('top-secret/value')), 'unreachable'],
    ];
    for (const [handler, kind] of cases) {
      const error = await rejectionOf(ownerToken(handler).token);
      assert.equal(error.kind, kind);
      assert.equal(error.mayHaveBeenApplied, false);
      assert.ok(!`${error.message} ${error.splitwiseReason} ${error.stack}`.includes('top-secret'), error.splitwiseReason);
      if (kind === 'busy') assert.equal(error.retryAfterMs, 3000);
    }
  });

  test('blank credentials and a bad limit are refused', async () => {
    assert.equal((await rejectionOf(fetchOwnerToken({ clientId: ' ', clientSecret: 'x' }))).code, 'badSetting');
    assert.equal((await rejectionOf(fetchOwnerToken({ ...credentials, clientSecret: '' }))).code, 'badSetting');
    assert.equal((await rejectionOf(fetchOwnerToken({ ...credentials, timeoutMs: 0 }))).code, 'badNumber');
  });
});

describe('settings from the Expo part, and receipts its fetch refuses', () => {
  test('a receipt form the app cannot send is a wrong input, not a lost connection', async () => {
    const { client, requests } = testClient(() => Promise.reject(new Error('Unsupported FormDataPart implementation')));
    const receipt = { uri: 'file:///receipt.jpg', name: 'receipt.jpg', type: 'image/jpeg' };
    await withRecordingFormData(async () => {
      const error = await rejectionOf(client.expenses.update(1, { receipt }));
      assert.deepEqual([error.name, error.code, requests.length], ['SplitwiseInputError', 'badReceipt', 1]);
    });
  });

  test("an app's own fetch carries every call of the link", async () => {
    const urls: string[] = [];
    const phone = createLinkContext();
    const context = createLinkContext({}, {
      fetch: (url, init) => {
        urls.push(url);
        return phone.platform.fetch!(url, init);
      },
    });
    assert.equal((await context.link.link()).status, 'linked');
    assert.equal(context.requests.length, 0);
    assert.deepEqual(urls.map((url) => new URL(url).host), ['server.example.com', 'server.example.com', 'secure.splitwise.com']);
  });

  test('link settings reach its client', async () => {
    const paths: string[] = [];
    const context = createLinkContext(
      { user: (request) => (request.path === 'get_groups' ? json({}, 500) : json({ user: { id: 11, first_name: 'Asha' } })) },
      { maxReadRetries: 0, onCall: ({ path }) => void paths.push(path) },
    );
    await context.link.link();
    assert.equal((await rejectionOf(context.link.client().groups.list())).kind, 'down');
    assert.deepEqual(paths, ['get_current_user', 'get_groups']);
  });
});

describe('receipts that would be lost or misreported', () => {
  test('an object the web FormData would turn into text is refused', async () => {
    const { client, requests } = testClient(saved);
    assert.equal((await rejectionOf(client.expenses.update(90, { receipt: PHOTO }))).code, 'badReceipt');
    assert.equal(requests.length, 0);
  });

  test('a file that cannot be read is refused, with no attempt counted', async () => {
    const events: CallEvent[] = [];
    const { client, requests } = testClient(saved, { onCall: (event) => events.push(event) });
    for (const reader of ['bytes', 'arrayBuffer']) {
      const receipt = { ...PHOTO, [reader]: () => Promise.reject(new Error('no such file')) };
      const error = await rejectionOf(client.expenses.create({ ...EXPENSE, receipt }));
      assert.deepEqual([error.name, error.code], ['SplitwiseInputError', 'badReceipt']);
    }
    assert.deepEqual([requests.length, events.length], [0, 0]);
  });

  test('a Blob of another type, or with neither type nor name, is refused', async () => {
    const { client } = testClient(saved);
    assert.equal((await rejectionOf(client.expenses.update(90, { receipt: new Blob(['x'], { type: 'text/html' }) }))).code, 'badReceipt');
    for (const type of ['image/png', 'application/pdf']) await client.expenses.update(90, { receipt: new Blob(['x'], { type }) });
  });
});

describe('the file name Splitwise judges a receipt by', () => {
  test('a Blob is named after its type, and a name with an ending is kept', async () => {
    const { client, requests } = testClient(saved);
    const named: [Blob, string][] = [
      [new Blob(['x'], { type: 'image/png' }), 'receipt.png'],
      [new Blob(['x'], { type: 'image/jpeg' }), 'receipt.jpg'],
      [new Blob(['x'], { type: 'application/pdf' }), 'receipt.pdf'],
      [new File(['x'], 'photo', { type: 'image/jpeg' }), 'photo.jpg'],
      [new File(['x'], 'bill.webp'), 'bill.webp'],
    ];
    for (const [receipt, name] of named) {
      await client.expenses.update(90, { receipt });
      assert.equal((formOf(requests.at(-1))['receipt'] as File).name, name);
    }
    for (const receipt of [new Blob(['x']), new File(['x'], 'photo')]) assert.equal((await rejectionOf(client.expenses.update(90, { receipt }))).code, 'badReceipt');
    assert.equal(requests.length, named.length);
  });

  test('the React Native form gets the ending too, and a file object is passed on as it is', async () => {
    await withRecordingFormData(async (appended) => {
      const { client } = testClient(saved);
      await client.expenses.update(90, { receipt: { ...PHOTO, name: 'photo' } });
      class PhoneFile {
        uri = PHOTO.uri;
        name = PHOTO.name;
        type = PHOTO.type;
        bytes = async () => new Uint8Array([1]);
      }
      const file = new PhoneFile();
      await client.expenses.update(90, { receipt: file });
      assert.deepEqual(appended[0], ['receipt', { ...PHOTO, name: 'photo.jpg' }]);
      assert.equal(appended[1]?.[1], file);
    });
  });
});

describe('isPayment', () => {
  const share = (userId: number, paidInHundredths: number, owedInHundredths: number) => ({ person: { userId }, paidInHundredths, owedInHundredths });
  test('takes only one full payer and one full receiver', async () => {
    const { client, requests } = testClient(saved);
    const pay = (change: object) => client.expenses.create({ ...EXPENSE, isPayment: true, ...change } as never);
    const refused = [
      { shares: equalShares({ costInHundredths: 500, userIds: [1, 2], paidByUserId: 1 }) },
      { shares: [share(1, 500, 0), share(2, 0, 250), share(3, 0, 250)] },
      { shares: [share(1, 500, 500)] },
      { shares: [share(1, 500, 500), share(2, 0, 0)] },
      { costInHundredths: 0, shares: [share(1, 0, 0), share(2, 0, 0)] },
      { shares: undefined, shouldSplitEqually: true, groupId: 7 },
    ];
    for (const change of refused) assert.equal((await rejectionOf(pay(change))).code, 'badShares', JSON.stringify(change));
    assert.equal(requests.length, 0);
    await pay({ shares: paymentShares({ fromUserId: 1, toUserId: 2, amountInHundredths: 500 }) });
    assert.deepEqual([requests[0]?.body.payment, requests[0]?.body.users__1__user_id, requests[0]?.body.users__1__paid_share], [true, 1, '5.00']);
  });
});

describe('secrets in any written form', () => {
  test('nested, quoted and in the query', async () => {
    const password = 'pa"ss word/1';
    const echo = (request: SentRequest) => json({ errors: { base: [`Bad ${request.url} ${JSON.stringify(request.body)} ${password}`] } }, 400);
    const { client } = testClient(echo);
    const nested = await rejectionOf(client.request({ method: 'POST', path: 'update_user/1', body: { user: { password } } }));
    const changed = await rejectionOf(client.users.update(1, { password }));
    for (const error of [nested, changed]) assert.doesNotMatch(`${error.message} ${error.splitwiseReason}`, /pa\W+ss|word.?.?.?1/);
    for (const query of [{ q: 'private value' }, { q: 'private value', other: '1' }]) {
      const error = await rejectionOf(client.request({ method: 'GET', path: 'test', query }));
      assert.doesNotMatch(`${error.message} ${error.splitwiseReason}`, /private/);
    }
    // One value repeated on its own, outside the whole query, in both forms.
    const alone = testClient(() => json({ errors: { base: ['Bad private value private%20value'] } }, 400)).client;
    assert.doesNotMatch((await rejectionOf(alone.request({ method: 'GET', path: 'test', query: { q: 'private value', other: '1' } }))).message, /private/);
    // The whole query, whose short values are not hidden one by one.
    const whole = testClient(() => json({ errors: { base: ['Bad a=1&b=2'] } }, 400)).client;
    assert.doesNotMatch((await rejectionOf(whole.request({ method: 'GET', path: 'test', query: { a: 1, b: 2 } }))).message, /a=1/);
  });

  test('a client secret with a quotation mark, and the reason beside it', async () => {
    const clientSecret = 'top"secret';
    const { fetch } = fakeFetch(() => json({ error: 'invalid_request', error_description: `Missing ${JSON.stringify(clientSecret)} ${clientSecret}` }, 400));
    const error = await rejectionOf(fetchOwnerToken({ clientId: 'a', clientSecret, fetch }));
    assert.match(error.splitwiseReason, /^invalid_request: Missing/);
    assert.doesNotMatch(error.splitwiseReason, /secret/);
  });
});

describe('other helpers', () => {
  test('a reply that lists errors is returned when asked, other failures still throw', async () => {
    const reply = { valid: false, confidence: 0.2, error: 'Who?', expense: { group_id: 1 } };
    const ask = (status: number) => testClient(() => json(reply, status)).client.request({ method: 'POST', path: 'some_action', body: { input: 'x' }, shouldAllowErrors: true });
    assert.deepEqual(await ask(200), { valid: false, confidence: 0.2, error: 'Who?', expense: { groupId: 1 } });
    assert.equal((await rejectionOf(ask(500))).kind, 'down');
  });

  test('addUser gives null when Splitwise describes nobody', async () => {
    assert.equal(await testClient(() => json({ success: true, user: {} })).client.groups.addUser(7, { userId: 2 }), null);
  });

  test('website sign-in: the address matches the verifier, and the code is traded', async () => {
    const app = { clientId: 'app-id', callbackUrl: 'https://example.com/callback' };
    const { url, state, codeVerifier } = await createWebSignIn(app);
    const query = new URL(url).searchParams;
    assert.equal(url.split('?')[0], 'https://secure.splitwise.com/oauth/authorize');
    assert.deepEqual([query.get('state'), query.get('redirect_uri')], [state, app.callbackUrl]);
    assert.equal(query.get('code_challenge'), createHash('sha256').update(codeVerifier).digest('base64url'));
    assert.notEqual((await createWebSignIn(app)).state, state);
    const fake = fakeFetch(() => json({ access_token: 'user-token' }));
    const options = { ...app, clientSecret: 'secret', code: 'the-code', codeVerifier };
    assert.equal(await fetchUserToken({ ...options, fetch: fake.fetch }), 'user-token');
    assert.deepEqual(fake.requests[0]?.body, { grant_type: 'authorization_code', code: 'the-code', redirect_uri: app.callbackUrl, code_verifier: codeVerifier, client_id: 'app-id', client_secret: 'secret' });
    assert.equal((await rejectionOf(fetchUserToken({ ...options, code: '' }))).code, 'badSetting');
    const refusing = fakeFetch(() => json({ error: 'invalid_grant', error_description: 'the-code' }, 400));
    const refused = await rejectionOf(fetchUserToken({ ...options, fetch: refusing.fetch }));
    assert.deepEqual([refused.kind, refused.splitwiseReason], ['refused', 'invalid_grant: [hidden]']);
  });
});
