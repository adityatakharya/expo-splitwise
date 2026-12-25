// The sign-in server on plain Node. Start it with SPLITWISE_CLIENT_ID, SPLITWISE_CLIENT_SECRET, PUBLIC_URL and
// DEMO_SESSION_TOKEN set. Put it behind HTTPS.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createMemoryStore, createSplitwiseSignInServer } from 'expo-splitwise/server';

const LARGEST_BODY_BYTES = 16_384;
const publicUrl = process.env['PUBLIC_URL'] ?? 'http://localhost:3000';

const signInServer = createSplitwiseSignInServer({
  clientId: process.env['SPLITWISE_CLIENT_ID'] ?? '',
  clientSecret: process.env['SPLITWISE_CLIENT_SECRET'] ?? '',
  callbackUrl: `${publicUrl}/splitwise/callback`,
  allowedReturnUrls: ['myapp://splitwise'],
  // Development only: a restart forgets every sign-in under way. Use a database in production.
  store: createMemoryStore(),
  // Replace with a check of your own login. This one accepts a single demo token.
  getCallerId: (request) => {
    const demoToken = process.env['DEMO_SESSION_TOKEN'];
    return demoToken && request.headers.get('Authorization') === `Bearer ${demoToken}` ? 'demo-user' : null;
  },
});

/** Null when the body is larger than any sign-in request. */
async function readBody(incoming: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let byteCount = 0;
  for await (const chunk of incoming as AsyncIterable<Buffer>) {
    byteCount += chunk.length;
    if (byteCount > LARGEST_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function answer(incoming: IncomingMessage): Promise<Response> {
  const url = new URL(incoming.url ?? '/', publicUrl);
  const method = incoming.method ?? 'GET';
  const body = method === 'POST' ? await readBody(incoming) : undefined;
  if (body === null) return new Response('Too large', { status: 413 });
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) if (typeof value === 'string') headers.set(name, value);
  const request = new Request(url, { method, headers, ...(body === undefined ? {} : { body }) });
  if (url.pathname === '/splitwise/sign-in') return signInServer.handleAction(request);
  if (url.pathname === '/splitwise/callback') return signInServer.handleCallback(request);
  return new Response('Not found', { status: 404 });
}

createServer((incoming: IncomingMessage, outgoing: ServerResponse) => {
  answer(incoming)
    .then(async (response) => {
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(await response.text());
    })
    .catch(() => {
      outgoing.writeHead(500);
      outgoing.end();
    });
}).listen(Number(process.env['PORT'] ?? 3000));
