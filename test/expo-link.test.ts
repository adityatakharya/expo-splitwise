import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';

import { createSplitwiseLinkWith } from '../src/expo/link.ts';
import { sendExpense } from '../src/send.ts';
import { createLinkContext, linkedUrl, RETURN_URL, SERVER_URL } from './link-context.ts';
import { json, neverAnswers, rejectionOf, stalledBody } from './helpers.ts';

const connection = { accessToken: 'token-for-finish-1', userId: 11, name: 'Asha' };
const returns = (url: string) => async () => ({ type: 'success', url });
const actionsOf = (context: ReturnType<typeof createLinkContext>) =>
  context.requests.filter((request) => request.url === SERVER_URL).map((request) => request.body.action);

describe('link results', () => {
  test('linked, with PKCE and the app login', async () => {
    const context = createLinkContext();
    assert.deepEqual(await context.link.link(), { status: 'linked', connection });
    assert.deepEqual(await context.link.read(), connection);
    const [start, finish] = context.requests;
    assert.equal(start?.headers['authorization'], 'Bearer app-session');
    assert.equal(start?.body.returnUrl, RETURN_URL);
    assert.match(finish?.body.codeVerifier, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(start?.body.codeChallenge, createHash('sha256').update(finish?.body.codeVerifier).digest('base64url'));
    assert.equal(context.savedKeys().length, 1, 'the verifier is removed once used');
  });

  for (const [name, browser, status] of [
    ['refused on Splitwise', returns(`${RETURN_URL}?splitwise=cancelled`), 'cancelled'],
    ['browser closed', async () => ({ type: 'cancel' }), 'closed'],
    ['browser dismissed', async () => ({ type: 'dismiss' }), 'closed'],
    ['server said failed', returns(`${RETURN_URL}?splitwise=failed`), 'failed'],
    ['approved without a finish token', returns(`${RETURN_URL}?splitwise=approved`), 'failed'],
    ['an unrelated link', returns(`${RETURN_URL}?other=1`), 'failed'],
    ['no browser', async () => Promise.reject(new Error('no browser')), 'failed'],
  ] as const) {
    test(name, async () => {
      const context = createLinkContext({ browser });
      assert.deepEqual(await context.link.link(), { status });
      assert.equal(await context.link.read(), null);
    });
  }

  test('a link from somewhere else is not handled', async () => {
    assert.equal(await createLinkContext().link.finishFromUrl('myapp://invite?code=1'), null);
  });
});

describe('server and network failures', () => {
  const serverKinds = ['notSignedIn', 'expired', 'timeout', 'unreachable', 'busy', 'down', 'misconfigured', 'signInRefused', 'loginCheckFailed', 'unexpectedReply'];
  for (const code of serverKinds) {
    test(`server code ${code}`, async () => {
      const context = createLinkContext({ finish: () => json({ error: { code, message: 'x' } }, 400, { 'Retry-After': '4' }) });
      const error = await rejectionOf(context.link.link());
      assert.deepEqual([error.name, error.kind, error.retryAfterMs], ['SplitwiseLinkError', code, 4000]);
      assert.equal(await context.link.read(), null);
    });
  }

  for (const [name, start, kind] of [
    ['gateway 401', () => json({ code: 401, message: 'Invalid JWT' }, 401), 'notSignedIn'],
    ['wrong address', () => new Response('nope', { status: 404 }), 'misconfigured'],
    ['gateway 500', () => new Response('oops', { status: 500 }), 'down'],
    ['rate limited', () => new Response('slow down', { status: 429 }), 'busy'],
    ['success that is not JSON', () => new Response('<html>'), 'unexpectedReply'],
    ['no answer', neverAnswers, 'timeout'],
    ['stalled answer', () => stalledBody(), 'timeout'],
    ['offline', () => Promise.reject(new TypeError('offline')), 'unreachable'],
    ['return link not allowed', () => json({ error: { code: 'returnUrlNotAllowed' } }, 400), 'misconfigured'],
    ['unknown code', () => json({ error: { code: 'toString' } }, 418), 'unexpectedReply'],
    ['foreign address', () => json({ authorizeUrl: 'https://secure.splitwise.com.evil.example/oauth/authorize?x=1' }), 'unexpectedReply'],
    ['plain http', () => json({ authorizeUrl: 'http://secure.splitwise.com/oauth/authorize?x=1' }), 'unexpectedReply'],
    ['no address', () => json({}), 'unexpectedReply'],
  ] as const) {
    test(name, async () => {
      let browserOpened = false;
      const context = createLinkContext({
        start,
        timeoutMs: 50,
        browser: async () => {
          browserOpened = true;
          return { type: 'cancel' };
        },
      });
      assert.equal((await rejectionOf(context.link.link())).kind, kind);
      assert.equal(browserOpened, false);
    });
  }

  test('a reply without a token saves nothing', async () => {
    const context = createLinkContext({ finish: () => json({}) });
    assert.equal((await rejectionOf(context.link.link())).kind, 'unexpectedReply');
    assert.equal(await context.link.read(), null);
  });

  test('a failed last step can be tried again with the same link', async () => {
    let attempts = 0;
    const context = createLinkContext({ finish: () => ((attempts += 1) === 1 ? json({}, 503) : json({ accessToken: 'token-for-finish-1' })) });
    assert.equal((await rejectionOf(context.link.link())).kind, 'down');
    assert.deepEqual(await context.link.finishFromUrl(linkedUrl()), { status: 'linked', connection });
  });
});

describe('Splitwise fails after the token arrived', () => {
  /** Reading the user fails until `isUp` is set; the server gives each token only once. */
  function createFailingContext(failure: () => Response) {
    const splitwise = { isUp: false };
    let finishCount = 0;
    const context = createLinkContext({
      finish: (request) => ((finishCount += 1) === 1 ? json({ accessToken: `token-for-${request.body.finishToken}` }) : json({ error: { code: 'expired' } }, 400)),
      user: () => (splitwise.isUp ? json({ user: { id: 11, first_name: 'Asha', last_name: null } }) : failure()),
    });
    return { context, splitwise };
  }

  test('linking again completes it without a new approval, even after a restart', async () => {
    const { context, splitwise } = createFailingContext(() => json({}, 503));
    assert.equal((await rejectionOf(context.link.link())).kind, 'down');
    assert.equal(await context.link.read(), null);
    splitwise.isUp = true;
    const platform = { ...context.platform, openAuthSession: async () => Promise.reject(new Error('the browser must not open')) };
    const afterRestart = createSplitwiseLinkWith(platform, context.linkOptions);
    assert.deepEqual(await afterRestart.link(), { status: 'linked', connection });
    assert.deepEqual(actionsOf(context), ['start', 'finish']);
    assert.equal(context.savedKeys().length, 1, 'nothing is left waiting');
  });

  test('the same link completes it too', async () => {
    const { context, splitwise } = createFailingContext(() => json({}, 503));
    await rejectionOf(context.link.link());
    splitwise.isUp = true;
    assert.deepEqual(await context.link.finishFromUrl(linkedUrl()), { status: 'linked', connection });
  });

  test('a token Splitwise refuses leads to a new approval', async () => {
    const { context } = createFailingContext(() => json({ error: 'invalid' }, 401));
    assert.equal((await rejectionOf(context.link.link())).kind, 'signInRefused');
    await rejectionOf(context.link.link());
    assert.deepEqual(actionsOf(context), ['start', 'finish', 'start', 'finish']);
  });

  test('unlinking forgets the waiting token', async () => {
    const { context } = createFailingContext(() => json({}, 503));
    await rejectionOf(context.link.link());
    await context.link.unlink();
    assert.equal(context.savedKeys().length, 0);
  });
});

describe('an approval that can never be completed', () => {
  for (const [name, user] of [
    ['not found', () => json({}, 404)],
    ['bad request', () => json({}, 400)],
    ['a user without an id', () => json({ user: {} })],
  ] as const) {
    test(`${name} does not block the next link()`, async () => {
      const context = createLinkContext({ user });
      assert.equal((await rejectionOf(context.link.link())).kind, 'unexpectedReply');
      assert.equal(context.savedKeys().length, 0);
      await rejectionOf(context.link.link());
      assert.deepEqual(actionsOf(context), ['start', 'finish', 'start', 'finish']);
    });
  }

  test('a waiting token that turns out bad leads straight to the browser', async () => {
    let userReplies = [() => json({}, 503), () => json({}, 503), () => json({}, 503), () => json({}, 404)];
    const context = createLinkContext({ user: () => (userReplies.shift() ?? (() => json({ user: { id: 11, first_name: 'Asha' } })))() });
    assert.equal((await rejectionOf(context.link.link())).kind, 'down');
    assert.equal((await context.link.link()).status, 'linked');
    assert.deepEqual(actionsOf(context), ['start', 'finish', 'start', 'finish']);
  });
});

describe('an old approval still finishing while a new one starts', () => {
  for (const [name, oldUser] of [
    ['succeeds', () => json({ user: { id: 1, first_name: 'Old' } })],
    ['fails for good', () => json({}, 404)],
  ] as const) {
    test(`the new one wins when the old one ${name}`, async () => {
      let releaseOld = () => {};
      const held = new Promise<void>((resolve) => (releaseOld = resolve));
      const context = createLinkContext({
        user: async (request) => {
          if (request.headers['authorization'] !== 'Bearer token-for-finish-1') return json({ user: { id: 11, first_name: 'New', last_name: null } });
          await held;
          return oldUser();
        },
      });
      await context.startWithoutReturning();
      const old = context.link.finishFromUrl(linkedUrl('finish-1')).catch((error) => error.kind);
      const pendingKey = [...context.saved.keys()].find((key) => key.includes('.sign-in.'))!;
      await new Promise((resolve) => setTimeout(resolve, 5));
      context.saved.set(pendingKey, JSON.stringify({ codeVerifier: 'n'.repeat(43) }));
      releaseOld();
      await old;
      assert.equal(JSON.parse(context.saved.get(pendingKey) ?? '{}').codeVerifier, 'n'.repeat(43), 'the newer sign-in is untouched');
      const result = await context.link.finishFromUrl(linkedUrl('finish-2'));
      assert.equal(result?.status === 'linked' && result.connection.name, 'New');
    });
  }

  test('an old one that is slower does not replace the new connection', async () => {
    let releaseOld = () => {};
    const held = new Promise<void>((resolve) => (releaseOld = resolve));
    const context = createLinkContext({
      user: async (request) => {
        const isOld = request.headers['authorization'] === 'Bearer token-for-finish-1';
        if (isOld) await held;
        return json({ user: { id: isOld ? 1 : 11, first_name: isOld ? 'Old' : 'New' } });
      },
    });
    await context.startWithoutReturning();
    const old = context.link.finishFromUrl(linkedUrl('finish-1'));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await context.link.finishFromUrl(linkedUrl('finish-2'));
    releaseOld();
    const result = await old;
    assert.equal(result?.status === 'linked' && result.connection.name, 'New');
    assert.equal((await context.link.read())?.name, 'New');
  });
});

describe('old links', () => {
  test('one delivered while linking again does not count as the new approval', async () => {
    const context = createLinkContext();
    await context.link.link();
    context.platform.openAuthSession = async () => {
      void context.link.finishFromUrl(linkedUrl('finish-1'));
      return { type: 'cancel' };
    };
    assert.deepEqual(await context.link.link(), { status: 'closed' });
    const afterRestart = createSplitwiseLinkWith({ ...context.platform }, context.linkOptions);
    assert.deepEqual(await afterRestart.link(), { status: 'closed' });
  });

  for (const [name, isApproved, status] of [
    ['hides a new approval', true, 'linked'],
    ['counts as an approval', false, 'closed'],
  ] as const) {
    test(`after a restart, an old link never ${name}`, async () => {
      const context = createLinkContext();
      await context.link.link();
      const platform = { ...context.platform };
      const afterRestart = createSplitwiseLinkWith(platform, context.linkOptions);
      platform.openAuthSession = async () => {
        if (isApproved) void afterRestart.finishFromUrl(linkedUrl('finish-2'));
        void afterRestart.finishFromUrl(linkedUrl('finish-1'));
        return { type: 'dismiss' };
      };
      const result = await afterRestart.link();
      assert.equal(result.status, status);
      if (result.status === 'linked') assert.equal(result.connection.accessToken, 'token-for-finish-2');
    });
  }

  test('a failing older link never hides a new approval', async () => {
    const context = createLinkContext({ finish: (request) => (request.body.finishToken === 'finish-0' ? json({ error: { code: 'expired' } }, 400) : json({ accessToken: 'new-token' })) });
    context.platform.openAuthSession = async () => {
      void context.link.finishFromUrl(linkedUrl('finish-2'));
      void context.link.finishFromUrl(linkedUrl('finish-0')).catch(() => {});
      return { type: 'dismiss' };
    };
    assert.equal((await context.link.link()).status, 'linked');
    assert.equal((await context.link.read())?.accessToken, 'new-token');
  });

  test('a return link with other letters is recognised when encoded', async () => {
    const { link } = createLinkContext({}, { returnUrl: 'myapp://café' });
    assert.deepEqual(await link.finishFromUrl('myapp://caf%C3%A9?splitwise=cancelled'), { status: 'cancelled' });
    assert.equal(await link.finishFromUrl('myapp://%E0%A4%A?splitwise=cancelled'), null);
  });

  async function linkedTwice() {
    const context = createLinkContext();
    await context.link.link();
    await context.startWithoutReturning();
    await context.link.finishFromUrl(linkedUrl('finish-2'));
    return context;
  }

  test('an older link gives the current connection, not its own old token', async () => {
    const context = await linkedTwice();
    const result = await context.link.finishFromUrl(linkedUrl('finish-1'));
    assert.equal(result?.status === 'linked' && result.connection.accessToken, 'token-for-finish-2');
  });

  test('after unlinking, a link already used does nothing, even after a restart', async () => {
    const context = await linkedTwice();
    await context.link.unlink();
    assert.deepEqual(await context.link.finishFromUrl(linkedUrl('finish-1')), { status: 'closed' });
    const afterRestart = createSplitwiseLinkWith({ ...context.platform }, context.linkOptions);
    assert.deepEqual(await afterRestart.finishFromUrl(linkedUrl('finish-2')), { status: 'closed' });
    assert.equal(actionsOf(context).filter((action) => action === 'finish').length, 2);
  });

  test('a link to another place in the app is not handled', async () => {
    const { link } = createLinkContext();
    assert.equal(await link.finishFromUrl('myapp://settings?splitwise=on'), null);
    assert.deepEqual(await link.finishFromUrl('MyApp://splitwise/?splitwise=cancelled#'), { status: 'cancelled' });
  });
});

describe('secure storage fails', () => {
  test('reading and calling say so', async () => {
    const context = createLinkContext();
    context.platform.secureStorage.get = async () => Promise.reject(new Error('Could not decrypt'));
    const { link } = createLinkContext();
    assert.equal(await link.read(), null);
    const broken = createSplitwiseLinkWith({ ...context.platform }, context.linkOptions);
    assert.equal((await rejectionOf(broken.read())).kind, 'storageFailed');
    assert.equal((await rejectionOf(broken.client().groups.list())).kind, 'storageFailed');
  });

  test('unreadable old data does not stop a new link', async () => {
    const context = createLinkContext();
    const { get, set } = context.platform.secureStorage;
    const rewritten = new Set<string>();
    const secureStorage = {
      ...context.platform.secureStorage,
      set: async (key: string, value: string) => {
        rewritten.add(key);
        await set(key, value);
      },
      get: async (key: string) => (rewritten.has(key) ? get(key) : Promise.reject(new Error('Could not decrypt'))),
    };
    const link = createSplitwiseLinkWith({ ...context.platform, secureStorage }, context.linkOptions);
    assert.deepEqual(await link.link(), { status: 'linked', connection });
  });

  test('tidying up may fail without undoing the link or blocking a later one', async () => {
    const context = createLinkContext();
    const { set } = context.platform.secureStorage;
    const secureStorage = {
      ...context.platform.secureStorage,
      set: async (key: string, value: string) => (key.includes('.last-finish.') ? Promise.reject(new Error('full')) : set(key, value)),
      delete: async (key: string) => (key.includes('.sign-in.') ? Promise.reject(new Error('locked')) : void context.saved.delete(key)),
    };
    const link = createSplitwiseLinkWith({ ...context.platform, secureStorage }, context.linkOptions);
    assert.deepEqual(await link.link(), { status: 'linked', connection });
    // Access ends later, with the used token still waiting: the browser must open again.
    context.saved.delete(context.savedKeys().find((key) => key.includes('.connection.'))!);
    context.platform.openAuthSession = async () => ({ type: 'success', url: linkedUrl('finish-2') });
    const again = createSplitwiseLinkWith({ ...context.platform, secureStorage }, context.linkOptions);
    await again.link();
    const sameRun = createLinkContext();
    await sameRun.link.link();
    const [connectionKey] = sameRun.savedKeys();
    sameRun.saved.set(connectionKey!.replace('.connection.', '.sign-in.'), JSON.stringify({ codeVerifier: 'v', finishToken: 'finish-1', accessToken: 'old' }));
    sameRun.saved.delete(connectionKey!);
    sameRun.platform.openAuthSession = async () => ({ type: 'success', url: linkedUrl('finish-2') });
    const result = await sameRun.link.link();
    assert.equal(result.status === 'linked' && result.connection.accessToken, 'token-for-finish-2');
  });

  test('a failure while keeping the token does not lose the approval', async () => {
    const context = createLinkContext();
    const { set } = context.platform.secureStorage;
    const secureStorage = {
      ...context.platform.secureStorage,
      set: async (key: string, value: string) => (value.includes('finishToken') ? Promise.reject(new Error('full')) : set(key, value)),
    };
    const link = createSplitwiseLinkWith({ ...context.platform, secureStorage }, context.linkOptions);
    assert.deepEqual(await link.link(), { status: 'linked', connection });
  });
});

describe('settings and shared client', () => {
  test('each link object keeps its own time limit', async () => {
    const context = createLinkContext({ user: (request) => (request.path === 'get_groups' ? neverAnswers() : json({ user: { id: 11, first_name: 'Asha' } })) });
    await context.link.link();
    const quick = createSplitwiseLinkWith(context.platform, { ...context.linkOptions, timeoutMs: 10 });
    assert.equal((await rejectionOf(quick.client().groups.list())).kind, 'timeout');
  });

  test('the server gets longer than its own limit for Splitwise', async (testContext) => {
    testContext.mock.timers.enable({ apis: ['setTimeout'] });
    const context = createLinkContext({ start: neverAnswers });
    let isSettled = false;
    const linking = rejectionOf(context.link.link()).then((error) => ((isSettled = true), error));
    const settle = async () => { for (let turn = 0; turn < 50; turn += 1) await Promise.resolve(); };
    await settle();
    testContext.mock.timers.tick(29_000);
    await settle();
    assert.equal(isSettled, false);
    testContext.mock.timers.tick(1_000);
    assert.equal((await linking).kind, 'timeout');
  });

  test('two sends of one reference at once add one expense, even from two link objects', async () => {
    const context = createLinkContext({
      user: (request) => {
        if (request.path === 'get_current_user') return json({ user: { id: 11, first_name: 'Asha' } });
        return json({ expenses: request.path === 'create_expense' ? [{ id: 90 }] : [] });
      },
    });
    await context.link.link();
    const expense = {
      description: 'Dinner',
      date: '2030-01-02T12:00:00Z',
      costInHundredths: 100,
      shares: [{ person: { userId: 11 }, paidInHundredths: 100, owedInHundredths: 100 }],
      groupId: 7,
    };
    const links = [context.link, createSplitwiseLinkWith(context.platform, context.linkOptions)];
    const sendAgain = () => sendExpense(links.pop()!.client(), { expense, reference: 'bill-000123' });
    const [first, second] = await Promise.allSettled([sendAgain(), sendAgain()]);
    assert.equal(first.status, 'fulfilled');
    assert.equal(second.status === 'rejected' && second.reason.code, 'alreadySending');
    assert.equal(context.requests.filter((request) => request.path === 'create_expense').length, 1);
  });

  test('bad time limits are refused', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, 2 ** 31]) {
      assert.throws(() => createLinkContext({}, { timeoutMs: bad }), /timeoutMs/);
      assert.throws(() => createLinkContext({}, { serverTimeoutMs: bad }), /serverTimeoutMs/);
    }
  });

  test('unlinking between start and the browser opens no browser', async () => {
    let browserOpened = false;
    const context = createLinkContext({
      start: async () => {
        await context.link.unlink();
        return json({ authorizeUrl: 'https://secure.splitwise.com/oauth/authorize?state=s' });
      },
      browser: async () => {
        browserOpened = true;
        return { type: 'cancel' };
      },
    });
    assert.deepEqual(await context.link.link(), { status: 'closed' });
    assert.equal(browserOpened, false);
  });

  test('after access ends, the same account can link again', async () => {
    let isRevoked = false;
    const context = createLinkContext({ user: () => (isRevoked ? json({}, 401) : json({ user: { id: 11, first_name: 'Asha', last_name: null } })) });
    await context.link.link();
    isRevoked = true;
    await rejectionOf(context.link.client().users.getCurrent());
    isRevoked = false;
    await context.startWithoutReturning();
    assert.equal((await context.link.finishFromUrl(linkedUrl('finish-2')))?.status, 'linked');
  });
});

describe('interrupted and repeated sign-ins', () => {
  test('the app closed during the browser step', async () => {
    const context = createLinkContext();
    await context.startWithoutReturning();
    const afterRestart = createSplitwiseLinkWith({ ...context.platform }, context.linkOptions);
    assert.deepEqual(await afterRestart.finishFromUrl(linkedUrl()), { status: 'linked', connection });
    // The same link again, after another restart, exchanges nothing more.
    const afterSecondRestart = createSplitwiseLinkWith({ ...context.platform }, context.linkOptions);
    assert.deepEqual(await afterSecondRestart.finishFromUrl(linkedUrl()), { status: 'linked', connection });
    assert.deepEqual(actionsOf(context), ['start', 'finish']);
  });

  test('a link delivered twice is exchanged once, even across two link objects', async () => {
    const context = createLinkContext();
    await context.startWithoutReturning();
    const other = createSplitwiseLinkWith(context.platform, context.linkOptions);
    const results = await Promise.all([context.link.finishFromUrl(linkedUrl()), other.finishFromUrl(linkedUrl())]);
    assert.deepEqual(results, [{ status: 'linked', connection }, { status: 'linked', connection }]);
    await context.link.finishFromUrl(linkedUrl());
    assert.deepEqual(actionsOf(context), ['start', 'finish']);
  });

  test('the link route finishes while the browser reports itself closed', async () => {
    let route: Promise<unknown> | undefined;
    const context = createLinkContext({
      browser: async () => {
        route = context.link.finishFromUrl(linkedUrl());
        return { type: 'dismiss' };
      },
    });
    assert.deepEqual(await context.link.link(), { status: 'linked', connection });
    assert.deepEqual(await route, { status: 'linked', connection });
  });

  test('link() reports the failure the link route ran into', async () => {
    const context = createLinkContext({
      finish: () => json({ error: { code: 'busy' } }, 429),
      browser: async () => {
        await context.link.finishFromUrl(linkedUrl()).catch(() => {});
        return { type: 'dismiss' };
      },
    });
    assert.equal((await rejectionOf(context.link.link())).kind, 'busy');
  });

  test('unlinking while the browser is open closes the sign-in', async () => {
    const context = createLinkContext({
      browser: async () => {
        await context.link.unlink();
        return { type: 'success', url: linkedUrl() };
      },
    });
    assert.deepEqual(await context.link.link(), { status: 'closed' });
    assert.equal(context.savedKeys().length, 0);
  });

  test('a second link() while one runs shares it', async () => {
    const context = createLinkContext();
    const [first, second] = await Promise.all([context.link.link(), context.link.link()]);
    assert.equal(first, second);
    assert.deepEqual(actionsOf(context), ['start', 'finish']);
  });

  test('unlinking during a sign-in stays unlinked', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let reachedServer = () => {};
    const atServer = new Promise<void>((resolve) => (reachedServer = resolve));
    const context = createLinkContext({
      finish: async () => {
        reachedServer();
        await held;
        return json({ accessToken: 'late' });
      },
    });
    const linking = context.link.link();
    await atServer;
    await context.link.unlink();
    release();
    assert.deepEqual(await linking, { status: 'closed' });
    assert.equal(await context.link.read(), null);
    assert.equal(context.savedKeys().length, 0);
  });
});

describe('saved connections', () => {
  test('each account keeps its own, under keys that cannot collide', async () => {
    const first = createLinkContext();
    await first.link.link();
    const ids = ['account-2', 'a.b', 'a_2e_b', 'user@example.com', 'é', 'a b'];
    for (const accountId of ids) {
      const other = createSplitwiseLinkWith(first.platform, { ...first.linkOptions, accountId });
      assert.equal(await other.read(), null, accountId);
      await other.link();
    }
    assert.equal(first.savedKeys().length, ids.length + 1);
    await createSplitwiseLinkWith(first.platform, { ...first.linkOptions, accountId: 'account-2' }).unlink();
    assert.deepEqual(await first.link.read(), connection);
  });

  test('broken saved data counts as not linked', async () => {
    const context = createLinkContext();
    await context.link.link();
    const [key] = context.savedKeys();
    for (const broken of ['', '{', 'null', '[]', '{"accessToken":"t"}', '{"accessToken":"t","id":1}', '{"accessToken":"","userId":1,"name":""}', '{"accessToken":"t","userId":0,"name":""}']) {
      context.saved.set(key!, broken);
      assert.equal(await context.link.read(), null, broken);
      assert.equal((await rejectionOf(context.link.client().groups.list())).kind, 'notLinked');
    }
  });

  test('an ended connection is forgotten', async () => {
    let isRevoked = false;
    const context = createLinkContext({ user: () => (isRevoked ? json({}, 401) : json({ user: { id: 11, first_name: 'Asha' } })) });
    await context.link.link();
    isRevoked = true;
    assert.equal((await rejectionOf(context.link.client().users.getCurrent())).kind, 'accessEnded');
    assert.equal(await context.link.read(), null);
  });

  test('an old refusal arriving after a new link leaves the new link', async () => {
    let answerOld: (response: Response) => void = () => {};
    let oldSent = () => {};
    const sent = new Promise<void>((resolve) => (oldSent = resolve));
    const context = createLinkContext({
      user: (request) => {
        if (request.path !== 'get_current_user' && request.path === 'get_groups') {
          oldSent();
          return new Promise<Response>((resolve) => (answerOld = resolve));
        }
        return json({ user: { id: 11, first_name: 'Asha' } });
      },
    });
    await context.link.link();
    const old = rejectionOf(context.link.client().groups.list());
    await sent;
    await context.startWithoutReturning();
    await context.link.finishFromUrl(linkedUrl('finish-2'));
    answerOld(json({}, 401));
    assert.equal((await old).kind, 'accessEnded');
    assert.equal((await context.link.read())?.accessToken, 'token-for-finish-2');
  });

  test('blank settings are refused', () => {
    for (const blank of ['accountId', 'serverUrl', 'returnUrl']) {
      assert.throws(() => createLinkContext({}, { [blank]: ' ' }), new RegExp(blank));
    }
  });
});
