import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, mock, test } from 'node:test';

import { createMemoryStore, createSplitwiseSignInServer, type SignInServerSettings, type SignInStore } from '../src/server/index.ts';
import { fakeFetch, json, neverAnswers, rejectionOf, stalledBody } from './helpers.ts';

const CLIENT_SECRET = 'client-secret-xyz';
const CODE = 'authorization-code-123';
const VERIFIER = 'v'.repeat(43);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const RETURN_URL = 'myapp://splitwise';

function createContext(overrides: Partial<SignInServerSettings> = {}, tokenReply: () => Response | Promise<Response> = () => json({ access_token: 'user-token' })) {
  const reported: Error[] = [];
  const fake = fakeFetch(tokenReply);
  const store = createMemoryStore();
  const server = createSplitwiseSignInServer({
    clientId: 'client-id',
    clientSecret: CLIENT_SECRET,
    callbackUrl: 'https://server.example.com/callback',
    allowedReturnUrls: [RETURN_URL],
    store,
    getCallerId: (request) => request.headers.get('X-Caller'),
    fetch: fake.fetch,
    onError: (error) => void reported.push(error),
    ...overrides,
  });
  const action = (body: unknown, callerId: string | null = 'caller-1', init: RequestInit = {}) =>
    server.handleAction(
      new Request('https://server.example.com/sign-in', {
        method: 'POST',
        headers: callerId ? { 'X-Caller': callerId } : {},
        body: typeof body === 'string' ? body : JSON.stringify(body),
        ...init,
      }),
    );
  const callback = (query: string, method = 'GET') => server.handleCallback(new Request(`https://server.example.com/callback${query}`, { method }));
  const start = (returnUrl = RETURN_URL, callerId = 'caller-1') => action({ action: 'start', returnUrl, codeChallenge: CHALLENGE }, callerId);
  const finish = (finishToken: string, callerId = 'caller-1', codeVerifier = VERIFIER) => action({ action: 'finish', finishToken, codeVerifier }, callerId);

  async function startedState(returnUrl?: string): Promise<string> {
    const { authorizeUrl } = await (await start(returnUrl)).json();
    return new URL(authorizeUrl).searchParams.get('state')!;
  }
  async function approved(): Promise<string> {
    const reply = await callback(`?state=${await startedState()}&code=${CODE}`);
    return new URL(reply.headers.get('Location')!).searchParams.get('finish')!;
  }
  return { server, action, callback, start, finish, startedState, approved, reported, requests: fake.requests, store };
}

const codeOf = async (reply: Response) => (await reply.json()).error.code;

describe('the whole sign-in', () => {
  test('start, approve, finish', async () => {
    const context = createContext();
    const reply = await context.start();
    assert.equal(reply.headers.get('Cache-Control'), 'no-store');
    const url = new URL((await reply.json()).authorizeUrl);
    assert.equal(url.origin + url.pathname, 'https://secure.splitwise.com/oauth/authorize');
    const { state, ...query } = Object.fromEntries(url.searchParams);
    assert.match(state!, /^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(query, {
      response_type: 'code',
      client_id: 'client-id',
      redirect_uri: 'https://server.example.com/callback',
      code_challenge: CHALLENGE,
      code_challenge_method: 'S256',
    });

    const redirect = await context.callback(`?state=${state}&code=${CODE}`);
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get('Referrer-Policy'), 'no-referrer');
    assert.equal(redirect.headers.get('Cache-Control'), 'no-store');
    const location = new URL(redirect.headers.get('Location')!);
    assert.equal(location.searchParams.get('splitwise'), 'approved');

    const finished = await context.finish(location.searchParams.get('finish')!);
    assert.equal(finished.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await finished.json(), { accessToken: 'user-token' });
    assert.deepEqual(context.requests[0]?.body, {
      grant_type: 'authorization_code',
      code: CODE,
      redirect_uri: 'https://server.example.com/callback',
      client_id: 'client-id',
      client_secret: CLIENT_SECRET,
      code_verifier: VERIFIER,
    });
    assert.equal(await codeOf(await context.finish(location.searchParams.get('finish')!)), 'expired');
    assert.deepEqual(context.reported, []);
  });

  test('a state is used once', async () => {
    const context = createContext();
    const state = await context.startedState();
    assert.equal((await context.callback(`?state=${state}&code=${CODE}`)).status, 302);
    for (const query of [`?state=${state}&code=other`, `?state=${state}&error=access_denied`]) {
      const replay = await context.callback(query);
      assert.equal(replay.status, 400);
      assert.equal(replay.headers.get('Location'), null);
    }
  });

  test('refusal, another error, and no code', async () => {
    for (const [extra, status] of [['&error=access_denied', 'cancelled'], ['&error=server_error', 'failed'], ['', 'failed'], ['&code=', 'failed'], [`&code=${CODE}&error=x`, 'failed']] as const) {
      const context = createContext();
      const reply = await context.callback(`?state=${await context.startedState()}${extra}`);
      assert.equal(reply.headers.get('Location'), `${RETURN_URL}?splitwise=${status}`);
    }
  });

  test('the return link keeps its own query', async () => {
    const context = createContext();
    const state = await context.startedState(`${RETURN_URL}?screen=2&finish=old`);
    const location = new URL((await context.callback(`?state=${state}&error=access_denied`)).headers.get('Location')!);
    assert.deepEqual(Object.fromEntries(location.searchParams), { screen: '2', splitwise: 'cancelled' });
  });

  test('unknown, missing and expired states, and other methods', async () => {
    const context = createContext();
    assert.equal((await context.callback('?state=unknown&code=a')).status, 400);
    assert.equal((await context.callback('?code=a')).status, 400);
    const state = await context.startedState();
    for (const method of ['HEAD', 'POST']) assert.equal((await context.callback(`?state=${state}&code=${CODE}`, method)).status, 405);
    assert.equal((await context.callback(`?state=${state}&code=${CODE}`)).status, 302, 'a HEAD did not use the state up');
  });

  test('state and finish token last 10 minutes', async () => {
    mock.timers.enable({ apis: ['Date'], now: 0 });
    try {
      const context = createContext();
      const lateState = await context.startedState();
      const finishToken = await context.approved();
      mock.timers.tick(10 * 60 * 1000);
      assert.equal((await context.callback(`?state=${lateState}&code=a`)).status, 400);
      assert.equal(await codeOf(await context.finish(finishToken)), 'expired');
    } finally {
      mock.timers.reset();
    }
  });

  test("another caller's finish token and a wrong verifier are refused", async () => {
    const context = createContext();
    const finishToken = await context.approved();
    assert.equal(await codeOf(await context.finish(finishToken, 'caller-2')), 'expired');
    assert.equal(await codeOf(await context.finish(finishToken, 'caller-1', 'w'.repeat(43))), 'signInRefused');
    assert.equal(context.requests.length, 0);
    assert.equal((await context.finish(finishToken)).status, 200, 'the rightful caller can still finish');
  });
});

describe('token exchange failures', () => {
  for (const [name, reply, code, status] of [
    ['no answer', neverAnswers, 'timeout', 504],
    ['stalled body', () => stalledBody(), 'timeout', 504],
    ['offline', () => Promise.reject(new TypeError(`fetch failed ${CLIENT_SECRET}`)), 'unreachable', 502],
    ['rate limit', () => json({}, 429, { 'Retry-After': '7' }), 'busy', 429],
    ['outage', () => new Response('<html>', { status: 503 }), 'down', 502],
    ['wrong secret', () => json({ error: 'invalid_client' }, 401), 'misconfigured', 500],
    ['bad code', () => json({ error: 'invalid_grant' }, 400), 'signInRefused', 400],
    ['no token', () => json({}), 'unexpectedReply', 502],
    ['not JSON', () => new Response('ok'), 'unexpectedReply', 502],
  ] as const) {
    test(name, async () => {
      let shouldFail = true;
      const context = createContext({ timeoutMs: 50 }, () => (shouldFail ? reply() : json({ access_token: 'user-token' })));
      const finishToken = await context.approved();
      const failed = await context.finish(finishToken);
      assert.equal(failed.status, status);
      if (code === 'busy') assert.equal(failed.headers.get('Retry-After'), '7');
      const text = await failed.text();
      assert.equal(JSON.parse(text).error.code, code);
      const everything = text + context.reported.map((error) => `${error.message} ${error.stack}`).join();
      for (const secret of [CLIENT_SECRET, CODE, finishToken, VERIFIER]) assert.ok(!everything.includes(secret));
      assert.equal(context.reported.length, code === 'misconfigured' ? 1 : 0);
      shouldFail = false;
      assert.equal((await context.finish(finishToken)).status, 200, 'the approval is kept for another try');
    });
  }
});

describe('requests', () => {
  test('method, login and body', async () => {
    const context = createContext();
    assert.equal((await context.server.handleAction(new Request('https://server.example.com/sign-in'))).status, 405);
    const anonymous = await context.action({ action: 'start' }, null);
    assert.equal(anonymous.status, 401);
    assert.equal(await codeOf(anonymous), 'notSignedIn');
    const bad = [
      'not json',
      '[]',
      '',
      { action: 'other' },
      { action: 'start', returnUrl: RETURN_URL, codeChallenge: 'short' },
      { action: 'start', codeChallenge: CHALLENGE },
      { action: 'finish', finishToken: 'x', codeVerifier: VERIFIER },
      { action: 'finish', finishToken: 'x'.repeat(43), codeVerifier: 'x' },
      { action: 'start', returnUrl: RETURN_URL, codeChallenge: CHALLENGE, padding: 'x'.repeat(9000) },
    ];
    for (const body of bad) {
      const reply = await context.action(body);
      assert.equal(reply.status, 400, JSON.stringify(body).slice(0, 80));
      assert.equal(reply.headers.get('Cache-Control'), 'no-store');
    }
    assert.equal((await context.action('', 'caller-1', { body: null })).status, 400);
  });

  test('a login that cannot be checked is not reported as signed out', async () => {
    const context = createContext({
      getCallerId: (request) => {
        throw new Error(`auth down for ${request.headers.get('Authorization')}`);
      },
    });
    const reply = await context.action({}, 'x', { headers: { Authorization: 'Bearer app-session-token' } });
    assert.equal(reply.status, 503);
    assert.equal(await codeOf(reply), 'loginCheckFailed');
    assert.equal(context.reported.length, 1);
    assert.ok(!context.reported[0]!.message.includes('app-session-token'));
  });

  test('open redirects are refused', async () => {
    const context = createContext({ isExpoGoAllowed: true, allowedReturnUrls: [RETURN_URL, 'https://app.example.com/back'] });
    const refused = [
      'myapp://callback.evil',
      'myapp://splitwise.evil',
      'myapp://splitwise/more',
      'myapp://splitwise#x',
      'myapp://user@splitwise',
      'https://app.example.com/back/../evil',
      'https://app.example.com@evil.example/back',
      'https://evil.example/?next=https://app.example.com/back',
      'exp://evil.example',
      'exp://10.0.0.1.evil.example',
      'exp://10.0.0.1@evil.example',
      'exp://8.8.8.8:8081',
      'exp://172.32.0.1',
      'exp://10.0.0.1.nip.io',
      'exp://10.0.0.1.evil.example',
      'exp://10.0.0.1\\@evil.example',
      'javascript:alert(1)',
      ' myapp://splitwise',
      'not a link',
    ];
    for (const returnUrl of refused) assert.equal(await codeOf(await context.start(returnUrl)), 'returnUrlNotAllowed', returnUrl);
    const allowed = ['myapp://splitwise?a=1', 'exp://192.168.1.4:8081/--/splitwise', 'exp://localhost:8081', 'exp://10.0.0.1', 'exp://172.16.0.9'];
    for (const returnUrl of allowed) assert.equal((await context.start(returnUrl)).status, 200, returnUrl);
  });

  test('Expo Go is refused unless allowed, even when listed', async () => {
    const context = createContext({ allowedReturnUrls: [RETURN_URL, 'exp://192.168.1.4'] });
    assert.equal(await codeOf(await context.start('exp://192.168.1.4')), 'returnUrlNotAllowed');
  });

  test('blank settings throw', () => {
    for (const blank of [{ clientId: '' }, { clientSecret: ' ' }, { callbackUrl: '' }, { allowedReturnUrls: [] }, { allowedReturnUrls: [''] }, { store: undefined as never }, { getCallerId: undefined as never }]) {
      assert.throws(() => createContext(blank), { name: 'SplitwiseInputError' }, JSON.stringify(blank));
    }
  });
});

describe('a failing store', () => {
  const failing = (method: keyof SignInStore) => ({
    ...createMemoryStore(),
    [method]: async (values: unknown) => {
      throw Object.assign(new Error(`query failed with ${JSON.stringify(values)} ${CLIENT_SECRET}`), { parameters: values });
    },
  });
  const assertNoSecrets = (reported: Error[], secrets: string[]) => {
    for (const error of reported) {
      const everything = `${error.message} ${error.stack} ${JSON.stringify(error)}`;
      for (const secret of secrets) assert.ok(!everything.includes(secret), everything);
    }
  };

  test('in the callback answers 500 in plain text', async () => {
    const context = createContext({ store: failing('approve') });
    const reply = await context.callback(`?state=${await context.startedState()}&code=${CODE}`);
    assert.equal(reply.status, 500);
    assert.match(reply.headers.get('Content-Type')!, /text\/plain/);
    assert.equal(context.reported.length, 1);
    assertNoSecrets(context.reported, [CODE, CLIENT_SECRET]);
  });

  test('while starting or finishing answers serverError', async () => {
    for (const method of ['create', 'find'] as const) {
      const context = createContext({ store: failing(method) });
      const reply = method === 'create' ? await context.start() : await context.finish('f'.repeat(43));
      assert.equal(await codeOf(reply), 'serverError');
      assert.equal(context.reported.length, 1);
      assertNoSecrets(context.reported, [CLIENT_SECRET, VERIFIER, 'f'.repeat(43)]);
    }
  });

  test('while tidying up does not stop the sign-in', async () => {
    for (const method of ['removeExpired', 'remove'] as const) {
      const store = createMemoryStore();
      const context = createContext({ store: Object.assign(store, { [method]: failing(method)[method] }) });
      const finished = await context.finish(await context.approved());
      assert.deepEqual(await finished.json(), { accessToken: 'user-token' });
      assert.ok(context.reported.length >= 1);
      assertNoSecrets(context.reported, [CLIENT_SECRET, CODE, 'user-token']);
    }
  });

  test('a broken error reporter changes nothing', async () => {
    const context = createContext({
      store: failing('create'),
      onError: () => {
        throw new Error('reporter down');
      },
    });
    assert.equal((await context.start()).status, 500);
  });

  test('the memory store drops expired rows', async () => {
    const store = createMemoryStore();
    await store.create({ stateHash: 's', callerId: 'c', returnUrl: RETURN_URL, codeChallenge: 'x', expiresAtMs: 10 });
    await store.removeExpired(10);
    assert.equal(await store.approve({ stateHash: 's', code: 'c', finishHash: 'f', nowMs: 0 }), null);
  });
});

describe('login checks and settings', () => {
  test('no login header reaches onError', async () => {
    const failing = createContext({
      getCallerId: (request) => {
        const cookie = request.headers.get('Cookie')?.split('=')[1] ?? '';
        throw new Error(`Bad session ${cookie} ${decodeURIComponent(cookie)} ${request.headers.get('X-Jwt')}`);
      },
    });
    const reply = await failing.action({ action: 'start' }, null, { headers: { Cookie: 'session=s%3Acookie-secret-1', 'X-Jwt': 'key-secret-2' } });
    assert.equal(reply.status, 503);
    assert.doesNotMatch(failing.reported[0]?.message ?? '', /cookie-secret-1|key-secret-2/);
  });

  test('settings that could never work are refused at once', () => {
    for (const allowedReturnUrls of [['myapp://splitwise?x=1'], ['myapp://splitwise#a']]) assert.throws(() => createContext({ allowedReturnUrls }), /without a query/);
    for (const timeoutMs of [0, 2 ** 31]) assert.throws(() => createContext({ timeoutMs }), /timeoutMs/);
  });

  test('a code too long to be real ends the sign-in', async () => {
    const context = createContext();
    const reply = await context.callback(`?state=${await context.startedState()}&code=${'c'.repeat(2_049)}`);
    assert.match(reply.headers.get('Location') ?? '', /splitwise=failed/);
  });

  test('only invalid_client means a wrong setup', async () => {
    for (const [error, code] of [['invalid_client', 'misconfigured'], ['invalid_grant', 'signInRefused']] as const) {
      const context = createContext({}, () => json({ error }, 401));
      assert.equal((await (await context.finish(await context.approved())).json()).error.code, code);
    }
  });
});

describe('the pages a user can see in the browser', () => {
  test('are in English when the app gives no words', async () => {
    const reply = await createContext().callback('?state=unknown&code=c');
    assert.match(await reply.text(), /has expired/);
  });

  test('use the words the app gives for each problem', async () => {
    const context = createContext({ getPageText: (problem, request) => `${problem} ${new URL(request.url).pathname}` });
    assert.equal(await (await context.callback('')).text(), 'incomplete /callback');
    const expired = await context.callback('?state=unknown&code=c');
    assert.deepEqual([expired.status, await expired.text()], [400, 'expired /callback']);
    context.store.approve = () => Promise.reject(new Error('no database'));
    const failed = await context.callback('?state=unknown&code=c');
    assert.deepEqual([failed.status, await failed.text()], [500, 'failed /callback']);
  });

  test('fall back to English when the words fail or are blank, without reporting the code', async () => {
    const throwing = createContext({
      getPageText: (_problem, request) => {
        throw new Error(`no words for ${request.url}`);
      },
    });
    const reply = await throwing.callback(`?state=unknown-state&code=${CODE}`);
    assert.match(await reply.text(), /has expired/);
    assert.equal(throwing.reported.length, 1);
    assert.doesNotMatch(throwing.reported[0]!.message, new RegExp(`${CODE}|unknown-state`));
    assert.match(await (await createContext({ getPageText: () => ' ' }).callback('')).text(), /is incomplete/);
  });
});
