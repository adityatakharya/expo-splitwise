// A phone made of plain objects, and a sign-in server answered from functions.
import { createHash, randomBytes } from 'node:crypto';

import { createSplitwiseLinkWith, type LinkPlatform, type SplitwiseLinkOptions } from '../src/expo/link.ts';
import { fakeFetch, json, type SentRequest } from './helpers.ts';

export const RETURN_URL = 'myapp://splitwise';
export const SERVER_URL = 'https://server.example.com/sign-in';
export const linkedUrl = (finishToken = 'finish-1') => `${RETURN_URL}?splitwise=approved&finish=${finishToken}`;

type Replies = {
  start?: (request: SentRequest) => Response | Promise<Response>;
  finish?: (request: SentRequest) => Response | Promise<Response>;
  user?: (request: SentRequest) => Response | Promise<Response>;
  browser?: (authorizeUrl: string) => Promise<{ type: string; url?: string }>;
  timeoutMs?: number;
};

export function createPhone(replies: Replies = {}) {
  const saved = new Map<string, string>();
  const fake = fakeFetch((request) => {
    if (request.url === SERVER_URL && request.body.action === 'start') {
      return replies.start?.(request) ?? json({ authorizeUrl: 'https://secure.splitwise.com/oauth/authorize?state=s' });
    }
    if (request.url === SERVER_URL) return replies.finish?.(request) ?? json({ accessToken: `token-for-${request.body.finishToken}` });
    return replies.user?.(request) ?? json({ user: { id: 11, first_name: 'Asha', last_name: null } });
  });
  const platform: LinkPlatform = {
    randomBytes: (count) => new Uint8Array(randomBytes(count)),
    sha256Base64: async (text) => createHash('sha256').update(text).digest('base64'),
    secureStorage: {
      get: async (key) => saved.get(key) ?? null,
      set: async (key, value) => {
        if (!/^[A-Za-z0-9._-]+$/.test(key)) throw new Error('Invalid key');
        saved.set(key, value);
      },
      delete: async (key) => void saved.delete(key),
    },
    openAuthSession: async (url) => (replies.browser ? replies.browser(url) : { type: 'success', url: linkedUrl() }),
    fetch: fake.fetch,
    sleep: async () => {},
  };
  return { platform, saved, requests: fake.requests };
}

export function createLinkContext(replies: Replies = {}, options: Partial<SplitwiseLinkOptions> = {}) {
  const phone = createPhone(replies);
  const linkOptions: SplitwiseLinkOptions = {
    accountId: 'account-1',
    serverUrl: SERVER_URL,
    getHeaders: () => ({ Authorization: 'Bearer app-session' }),
    returnUrl: RETURN_URL,
    ...(replies.timeoutMs === undefined ? {} : { timeoutMs: replies.timeoutMs, serverTimeoutMs: replies.timeoutMs }),
    ...options,
  };
  const link = createSplitwiseLinkWith(phone.platform, linkOptions);
  /** Runs link() with the browser closed without an answer, which leaves the sign-in waiting. */
  async function startWithoutReturning() {
    const original = phone.platform.openAuthSession;
    phone.platform.openAuthSession = async () => ({ type: 'dismiss' });
    await link.link();
    phone.platform.openAuthSession = original;
  }
  /** What is saved, without the note of the last link used, which stays after unlinking. */
  const savedKeys = () => [...phone.saved.keys()].filter((key) => !key.includes('.last-finish.'));
  return { ...phone, link, linkOptions, startWithoutReturning, savedKeys };
}
