import { SplitwiseError, SplitwiseInputError, splitwiseReasonsOf, type SplitwiseErrorKind } from '../errors.ts';
import { DEFAULT_TIMEOUT_MS, SPLITWISE_TOKEN_URL } from '../internal/constants.ts';
import { toQueryString } from '../internal/encoding.ts';
import { requireTimeout } from '../internal/input.ts';
import { redactText } from '../internal/redact.ts';
import { retryAfterMsOf } from '../internal/retry-after.ts';
import { fetchWithTimeLimit, globalFetch, TransportFailure, type FetchLike, type TextReply } from '../internal/timed-fetch.ts';
import { hasText, parseJsonRecord } from '../internal/values.ts';
import type { SignInErrorCode } from './reply.ts';

export type TokenOutcome =
  | { accessToken: string }
  | { failure: SignInErrorCode; detail: string; status?: number; splitwiseReason?: string; retryAfterMs?: number | undefined };

/** Asks Splitwise's token endpoint for a token, keeping apart the failures that need different next steps. */
export async function requestToken(options: {
  fetch: FetchLike;
  timeoutMs: number;
  form: Record<string, string>;
}): Promise<TokenOutcome> {
  let response: TextReply;
  try {
    response = await fetchWithTimeLimit({
      fetch: options.fetch,
      url: SPLITWISE_TOKEN_URL,
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: toQueryString(options.form),
      },
      timeoutMs: options.timeoutMs,
    });
  } catch (error) {
    if (!(error instanceof TransportFailure)) throw error;
    return error.reason === 'timeout'
      ? { failure: 'timeout', detail: 'Splitwise did not answer the token request in time' }
      : { failure: 'unreachable', detail: 'Splitwise could not be reached for the token request' };
  }

  const reply = parseJsonRecord(response.text);
  const { status } = response;
  const detail = `Splitwise answered the token request with ${status}`;
  const answer = { status, splitwiseReason: [...splitwiseReasonsOf(reply), reply?.['error_description']].filter(hasText).join(': ') };
  if (status === 429) return { ...answer, failure: 'busy', detail, retryAfterMs: retryAfterMsOf(response.headers.get('Retry-After')) };
  if (status >= 500) return { ...answer, failure: 'down', detail };
  if (reply?.['error'] === 'invalid_client') {
    return { ...answer, failure: 'misconfigured', detail: `${detail} invalid_client: check the client id and secret` };
  }
  if (status >= 400) return { ...answer, failure: 'signInRefused', detail };
  const accessToken = reply?.['access_token'];
  if (!response.isOk || !hasText(accessToken)) return { ...answer, failure: 'unexpectedReply', detail: `${detail} and no token` };
  return { accessToken };
}

const KIND_OF_TOKEN_FAILURE: Partial<Record<SignInErrorCode, SplitwiseErrorKind>> = {
  timeout: 'timeout',
  unreachable: 'unreachable',
  busy: 'busy',
  down: 'down',
  unexpectedReply: 'unexpectedReply',
};

type AppCredentials = { clientId: string; clientSecret: string; timeoutMs?: number; fetch?: FetchLike };

/** Asks for a token and turns each failure into the error the rest of the package throws. */
async function fetchToken(options: AppCredentials, grant: Record<string, string>): Promise<string> {
  const { clientId, clientSecret } = options;
  if (!hasText(clientId) || !hasText(clientSecret)) throw new SplitwiseInputError('badSetting', 'clientId and clientSecret must not be blank');
  const outcome = await requestToken({
    fetch: options.fetch ?? globalFetch,
    timeoutMs: requireTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 'timeoutMs'),
    form: { ...grant, client_id: clientId, client_secret: clientSecret },
  });
  if (!('failure' in outcome)) return outcome.accessToken;
  const { failure, detail, status, retryAfterMs } = outcome;
  throw new SplitwiseError(KIND_OF_TOKEN_FAILURE[failure] ?? 'refused', detail, {
    status,
    retryAfterMs,
    splitwiseReason: redactText(outcome.splitwiseReason ?? '', [clientSecret, grant['code'], grant['code_verifier']]),
  });
}

/**
 * A token for the Splitwise account that registered the app (the client credentials grant), for scripts on your own
 * account. It needs the client secret, so never call it from a phone app.
 */
export async function fetchOwnerToken(options: AppCredentials): Promise<string> {
  return fetchToken(options, { grant_type: 'client_credentials' });
}

/**
 * Trades the code from your own callback for the user's token, for a website that signs users in itself. Check first
 * that the returned `state` is the one you gave this browser. A phone app uses createSplitwiseSignInServer instead.
 */
export async function fetchUserToken(options: AppCredentials & { code: string; callbackUrl: string; codeVerifier: string }): Promise<string> {
  const { code, callbackUrl, codeVerifier } = options;
  const blank = Object.entries({ code, callbackUrl, codeVerifier }).find(([, value]) => !hasText(value));
  if (blank) throw new SplitwiseInputError('badSetting', `${blank[0]} must not be blank`);
  return fetchToken(options, { grant_type: 'authorization_code', code, redirect_uri: callbackUrl, code_verifier: codeVerifier });
}
