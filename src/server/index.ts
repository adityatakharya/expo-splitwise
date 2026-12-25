// The part of Splitwise sign-in that needs the client secret. It never stores a token: the phone receives it and keeps
// it. The browser callback connects nothing by itself, so forwarding a sign-in link is not enough to link a stranger's
// account.
import { SplitwiseInputError } from '../errors.ts';
import { DEFAULT_TIMEOUT_MS } from '../internal/constants.ts';
import { requireTimeout } from '../internal/input.ts';
import { redactedError } from '../internal/redact.ts';
import { globalFetch, type FetchLike } from '../internal/timed-fetch.ts';
import { hasText, runIgnoringFailure, type UnknownRecord } from '../internal/values.ts';
import { authorizeUrlOf } from './authorize-url.ts';
import { readJsonBody } from './read-body.ts';
import { errorReply, jsonReply, redirectReply, textReply } from './reply.ts';
import { isAllowedReturnUrl } from './return-url.ts';
import { codeChallengeOf, randomSecret, sha256Hex } from './secrets.ts';
import type { SignInStore } from './store.ts';
import { requestToken } from './token-exchange.ts';

export { createMemoryStore } from './store.ts';
export { createWebSignIn } from './authorize-url.ts';
export { fetchOwnerToken, fetchUserToken } from './token-exchange.ts';
export type { NewSignIn, SignInStore } from './store.ts';
export type { SignInErrorCode } from './reply.ts';

const SIGN_IN_LIFETIME_MS = 10 * 60 * 1000;
const LONGEST_RETURN_URL = 2_048;
const LONGEST_CODE = 2_048;
const CODE_CHALLENGE_FORMAT = /^[A-Za-z0-9_-]{43}$/;
const CODE_VERIFIER_FORMAT = /^[A-Za-z0-9._~-]{43,128}$/;
const FINISH_TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/** The pages a user can see in the browser when a sign-in cannot go on. */
const PAGE_TEXTS = {
  incomplete: 'This sign-in link is incomplete. Return to the app and try again.',
  expired: 'This sign-in link has expired. Return to the app and try again.',
  failed: 'Sign-in could not be completed. Return to the app and try again.',
};

export type SignInPageProblem = keyof typeof PAGE_TEXTS;

export type SignInServerSettings = {
  clientId: string;
  clientSecret: string;
  /** The address of handleCallback, exactly as registered with Splitwise. */
  callbackUrl: string;
  /** Your app's return links, without their query, matched exactly. */
  allowedReturnUrls: string[];
  /** Also accept Expo Go links to a development server: any on a private network, and a tunnel's when it is listed above. */
  isExpoGoAllowed?: boolean;
  store: SignInStore;
  /**
   * Who is making this request, from your own login. Null when not signed in; throw when it cannot be
   * checked. Use the headers only: the body can be read once, and the sign-in needs it.
   */
  getCallerId: (request: Request) => string | null | Promise<string | null>;
  timeoutMs?: number;
  fetch?: FetchLike;
  /**
   * Your own words, shown as plain text in the browser, such as in the language of the request's Accept-Language.
   * English is used when left out, or when it gives no text.
   */
  getPageText?: (problem: SignInPageProblem, request: Request) => string;
  /** Receives failures with secrets removed. */
  onError?: (error: Error) => void | Promise<void>;
};

function checkSettings(settings: SignInServerSettings): void {
  const { clientId, clientSecret, callbackUrl, allowedReturnUrls, isExpoGoAllowed, store, getCallerId } = settings;
  const blank = Object.entries({ clientId, clientSecret, callbackUrl }).find(([, value]) => !hasText(value));
  if (blank) throw new SplitwiseInputError('badSetting', `${blank[0]} must not be blank`);
  // A link with a query or fragment here could never match, so it is refused now instead of failing every sign-in.
  const isUsable = (returnUrl: unknown) => hasText(returnUrl) && !/[?#]/.test(returnUrl);
  if (!Array.isArray(allowedReturnUrls) || !allowedReturnUrls.every(isUsable) || (!allowedReturnUrls.length && !isExpoGoAllowed)) {
    throw new SplitwiseInputError('badSetting', 'allowedReturnUrls must list your return links, without a query');
  }
  if (!store || typeof getCallerId !== 'function') throw new SplitwiseInputError('badSetting', 'store and getCallerId are required');
}

/** Headers that never carry a login. Every other one might, whatever its name. */
const HARMLESS_HEADER_NAME = /^(accept|content|sec-|user-agent$|host$|connection$|origin$|referer$)/i;
const SHORTEST_SECRET = 6;

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Every value a login header may carry, whole, in parts and decoded, because a failing login check may repeat any of them. */
function loginSecretsOf(headers: Headers): string[] {
  const values = [...headers].filter(([name]) => !HARMLESS_HEADER_NAME.test(name)).map(([, value]) => value);
  const parts = values.flatMap((value) => value.split(/[\s;,]+/)).flatMap((part) => [part, part.slice(part.indexOf('=') + 1)]);
  return [...values, ...parts]
    .flatMap((value) => [value, decoded(value)])
    .filter((value) => value.length >= SHORTEST_SECRET && value.toLowerCase() !== 'bearer');
}

export function createSplitwiseSignInServer(settings: SignInServerSettings) {
  checkSettings(settings);
  const { clientId, clientSecret, callbackUrl, store, getCallerId } = settings;
  const allowedReturnUrls = [...settings.allowedReturnUrls];
  const isExpoGoAllowed = settings.isExpoGoAllowed ?? false;
  const timeoutMs = requireTimeout(settings.timeoutMs ?? DEFAULT_TIMEOUT_MS, 'timeoutMs');
  const onError = settings.onError ?? ((error: Error) => console.error('Splitwise sign-in:', error.message));

  function report(context: string, error: unknown, secrets: (string | null | undefined)[] = []): void {
    const safe = redactedError(error, [clientSecret, ...secrets]);
    safe.message = `${context}: ${safe.message}`;
    runIgnoringFailure(() => onError(safe));
  }

  function problemPage(status: number, problem: SignInPageProblem, request: Request): Response {
    let text: unknown;
    try {
      text = settings.getPageText?.(problem, request);
    } catch (error) {
      report('Writing the page text failed', error, [...new URL(request.url).searchParams.values()]);
    }
    return textReply(status, hasText(text) ? text : PAGE_TEXTS[problem]);
  }

  async function start(callerId: string, body: UnknownRecord): Promise<Response> {
    const { returnUrl, codeChallenge } = body;
    if (typeof returnUrl !== 'string' || typeof codeChallenge !== 'string' || !CODE_CHALLENGE_FORMAT.test(codeChallenge)) {
      return errorReply('badRequest');
    }
    if (returnUrl.length > LONGEST_RETURN_URL || !isAllowedReturnUrl(returnUrl, { allowedReturnUrls, isExpoGoAllowed })) {
      return errorReply('returnUrlNotAllowed');
    }
    const state = randomSecret();
    const nowMs = Date.now();
    // Clearing old rows is housekeeping: a failure is reported and the sign-in goes on.
    await store.removeExpired(nowMs).catch((error) => report('Removing expired sign-ins failed', error));
    await store.create({ stateHash: await sha256Hex(state), callerId, returnUrl, codeChallenge, expiresAtMs: nowMs + SIGN_IN_LIFETIME_MS });
    return jsonReply({ authorizeUrl: authorizeUrlOf({ clientId, callbackUrl, state, codeChallenge }) });
  }

  async function finish(callerId: string, body: UnknownRecord): Promise<Response> {
    const { finishToken, codeVerifier } = body;
    if (typeof finishToken !== 'string' || typeof codeVerifier !== 'string') return errorReply('badRequest');
    if (!FINISH_TOKEN_FORMAT.test(finishToken) || !CODE_VERIFIER_FORMAT.test(codeVerifier)) return errorReply('badRequest');
    const finishHash = await sha256Hex(finishToken);
    const signIn = await store.find({ finishHash, callerId, nowMs: Date.now() });
    if (!signIn) return errorReply('expired');
    // Checked here as well, so the verifier matters even if the token endpoint were to ignore it.
    if ((await codeChallengeOf(codeVerifier)) !== signIn.codeChallenge) return errorReply('signInRefused');

    const outcome = await requestToken({
      fetch: settings.fetch ?? globalFetch,
      timeoutMs,
      form: {
        grant_type: 'authorization_code',
        code: signIn.code,
        redirect_uri: callbackUrl,
        client_id: clientId,
        client_secret: clientSecret,
        code_verifier: codeVerifier,
      },
    });
    if ('failure' in outcome) {
      if (outcome.failure === 'misconfigured') report('Token exchange failed', new Error(outcome.detail));
      return errorReply(outcome.failure, outcome.retryAfterMs);
    }
    // Removed only now, so a slow or failing exchange can be tried again with the same approval.
    await store
      .remove({ finishHash, callerId })
      .catch((error) => report('Removing a finished sign-in failed', error, [signIn.code, finishToken, codeVerifier, outcome.accessToken]));
    return jsonReply({ accessToken: outcome.accessToken });
  }

  /** The POST endpoint your app calls, with your own login headers. */
  async function handleAction(request: Request): Promise<Response> {
    if (request.method !== 'POST') return errorReply('methodNotAllowed');
    const loginSecrets = loginSecretsOf(request.headers);
    let callerId: string | null;
    try {
      callerId = await getCallerId(request);
    } catch (error) {
      report('Checking the login failed', error, loginSecrets);
      return errorReply('loginCheckFailed');
    }
    if (!callerId) return errorReply('notSignedIn');

    let body: UnknownRecord | null = null;
    try {
      body = await readJsonBody(request);
      if (body?.['action'] === 'start') return await start(callerId, body);
      if (body?.['action'] === 'finish') return await finish(callerId, body);
      return errorReply('badRequest');
    } catch (error) {
      const secrets = [body?.['finishToken'], body?.['codeVerifier']].filter(hasText);
      report('Handling a sign-in request failed', error, [...secrets, ...loginSecrets]);
      return errorReply('serverError');
    }
  }

  /** The GET address Splitwise sends the browser to. Public: the one-time state is what finds the sign-in. */
  async function handleCallback(request: Request): Promise<Response> {
    // Only GET, so that a link scanner's HEAD request cannot use the state up.
    if (request.method !== 'GET') return textReply(405, 'Use GET');
    const params = new URL(request.url).searchParams;
    const state = params.get('state');
    const code = params.get('code');
    const error = params.get('error');
    if (!state) return problemPage(400, 'incomplete', request);
    const finishToken = randomSecret();
    try {
      const stateHash = await sha256Hex(state);
      const nowMs = Date.now();
      const isApproved = !error && code !== null && code !== '' && code.length <= LONGEST_CODE;
      const signIn = isApproved
        ? await store.approve({ stateHash, code, finishHash: await sha256Hex(finishToken), nowMs })
        : await store.cancel({ stateHash, nowMs });
      if (!signIn) return problemPage(400, 'expired', request);
      const returnUrl = new URL(signIn.returnUrl);
      returnUrl.searchParams.set('splitwise', isApproved ? 'approved' : error === 'access_denied' ? 'cancelled' : 'failed');
      returnUrl.searchParams.delete('finish');
      if (isApproved) returnUrl.searchParams.set('finish', finishToken);
      return redirectReply(returnUrl.toString());
    } catch (failure) {
      report('The sign-in callback failed', failure, [code, state, finishToken]);
      return problemPage(500, 'failed', request);
    }
  }

  return { handleAction, handleCallback };
}
