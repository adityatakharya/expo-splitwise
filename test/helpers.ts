// Made-up Splitwise replies and a fetch that records what was sent.
import { createSplitwiseClient, type SplitwiseClientOptions } from '../src/client.ts';
import type { FetchLike } from '../src/internal/timed-fetch.ts';

export const API = 'https://secure.splitwise.com/api/v3.0/';
export const TOKEN = 'token-abc123';

export type SentRequest = {
  url: string;
  path: string;
  query: Record<string, string>;
  method: string;
  headers: Record<string, string>;
  body: any;
  /** The body exactly as handed to fetch. */
  sentBody: unknown;
};

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export const stalledBody = (status = 200) => new Response(new ReadableStream({ start() {} }), { status });

export const neverAnswers = () => new Promise<Response>(() => {});

type Handler = (request: SentRequest, index: number) => Response | Promise<Response>;

export function fakeFetch(handler: Handler) {
  const requests: SentRequest[] = [];
  const fetch: FetchLike = async (url, init) => {
    const parsed = new URL(url);
    const contentType = new Headers(init.headers).get('Content-Type') ?? '';
    const text = typeof init.body === 'string' ? init.body : undefined;
    const request: SentRequest = {
      url,
      path: url.startsWith(API) ? parsed.pathname.replace('/api/v3.0/', '') : parsed.pathname,
      query: Object.fromEntries(parsed.searchParams),
      method: init.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init.headers)),
      sentBody: init.body,
      body: text === undefined ? undefined : contentType.includes('json') ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text)),
    };
    requests.push(request);
    return handler(request, requests.length - 1);
  };
  return { fetch, requests };
}

export function testClient(handler: Handler, options: Partial<SplitwiseClientOptions> = {}) {
  const fake = fakeFetch(handler);
  const waits: number[] = [];
  const client = createSplitwiseClient({
    accessToken: TOKEN,
    fetch: fake.fetch,
    sleep: async (delayMs) => {
      waits.push(delayMs);
    },
    random: () => 0,
    ...options,
  });
  return { client, requests: fake.requests, waits };
}

export async function rejectionOf(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected a rejection');
}
