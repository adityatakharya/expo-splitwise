// Runs the built package on the Node version in use, because the tests themselves need a newer Node than the package does.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { createSplitwiseClient } from 'expo-splitwise';
import { createMemoryStore, createSplitwiseSignInServer } from 'expo-splitwise/server';

const reply = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

const client = createSplitwiseClient({ accessToken: 'a-token', fetch: async () => reply({ user: { id: 1, first_name: 'Asha' } }) });
assert.equal((await client.users.getCurrent()).firstName, 'Asha');

const server = createSplitwiseSignInServer({
  clientId: 'client-id',
  clientSecret: 'client-secret',
  callbackUrl: 'https://server.example.com/callback',
  allowedReturnUrls: ['myapp://splitwise'],
  store: createMemoryStore(),
  getCallerId: () => 'user-1',
});
const body = JSON.stringify({ action: 'start', returnUrl: 'myapp://splitwise', codeChallenge: 'c'.repeat(43) });
const started = await server.handleAction(new Request('https://server.example.com/sign-in', { method: 'POST', body }));
assert.equal(started.status, 200);
assert.match((await started.json()).authorizeUrl, /^https:\/\/secure\.splitwise\.com\//);

// A project that still uses require() can load it too.
assert.equal(typeof createRequire(import.meta.url)('expo-splitwise').createSplitwiseClient, 'function');

console.log(`The built package works on Node ${process.versions.node}`);
