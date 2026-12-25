// Rare paths that the feature tests do not reach.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createSplitwiseLinkWith } from '../src/expo/link.ts';
import { readQueryValues } from '../src/internal/encoding.ts';
import { redactText } from '../src/internal/redact.ts';
import { createMemoryStore, createSplitwiseSignInServer } from '../src/server/index.ts';
import { isAllowedReturnUrl } from '../src/server/return-url.ts';
import { rejectionOf } from './helpers.ts';
import { createLinkContext, linkedUrl } from './link-context.ts';

const LONE_SURROGATE = 'secret-\ud800-text';

describe('an unknown link after a restart, with no sign-in waiting', () => {
  test('gives the current connection when there is one', async () => {
    const context = createLinkContext();
    await context.link.link();
    const afterRestart = createSplitwiseLinkWith({ ...context.platform }, context.linkOptions);
    const result = await afterRestart.finishFromUrl(linkedUrl('finish-0'));
    assert.equal(result?.status === 'linked' && result.connection.accessToken, 'token-for-finish-1');
    assert.equal(context.requests.filter((request) => request.body?.action === 'finish').length, 1);
  });

  test('is expired when there is none', async () => {
    assert.equal((await rejectionOf(createLinkContext().link.finishFromUrl(linkedUrl('finish-0')))).kind, 'expired');
  });
});

describe('text that cannot be encoded or decoded', () => {
  test('a broken query value is left out, and the others stay', () => {
    assert.deepEqual([...readQueryValues('myapp://a?bad=%E0%A4%A&good=1+2')], [['good', '1 2']]);
  });

  test('a secret that is not valid Unicode is still hidden', () => {
    assert.equal(redactText(`Bad ${LONE_SURROGATE}`, [LONE_SURROGATE]), 'Bad [hidden]');
  });

  test('a broken cookie is still hidden from onError', async () => {
    const reported: string[] = [];
    const server = createSplitwiseSignInServer({
      clientId: 'client-id',
      clientSecret: 'client-secret',
      callbackUrl: 'https://server.example.com/callback',
      allowedReturnUrls: ['myapp://splitwise'],
      store: createMemoryStore(),
      getCallerId: (request) => {
        throw new Error(`Bad ${request.headers.get('Cookie')}`);
      },
      onError: (error) => void reported.push(error.message),
    });
    const reply = await server.handleAction(new Request('https://server.example.com/sign-in', { method: 'POST', headers: { Cookie: 'sid=%E0%A4%A-value' }, body: '{}' }));
    assert.equal(reply.status, 503);
    assert.doesNotMatch(reported.join(), /value/);
  });

  test('a return link that is not a link is refused', () => {
    assert.equal(isAllowedReturnUrl('not-a-link', { allowedReturnUrls: ['not-a-link'], isExpoGoAllowed: true }), false);
  });
});

describe('Expo Go through a tunnel', () => {
  const tunnel = 'exp://my-tunnel.example.com/--/splitwise';
  const isAllowed = (returnUrl: string, isExpoGoAllowed: boolean, allowedReturnUrls = [tunnel]) => isAllowedReturnUrl(returnUrl, { allowedReturnUrls, isExpoGoAllowed });

  test('is accepted only when listed exactly and switched on', () => {
    assert.equal(isAllowed(tunnel, true), true);
    assert.equal(isAllowed(`${tunnel}?a=1`, true), true);
    assert.equal(isAllowed(tunnel, false), false);
    assert.equal(isAllowed(tunnel, true, ['myapp://splitwise']), false);
    for (const other of ['exp://evil.example.com/--/splitwise', `${tunnel}/more`, 'exps://my-tunnel.example.com/--/splitwise']) assert.equal(isAllowed(other, true), false, other);
    assert.equal(isAllowed('exps://my-tunnel.example.com/--/splitwise', false, ['exps://my-tunnel.example.com/--/splitwise']), false);
  });
});
