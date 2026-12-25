// Calls from the phone to your sign-in server, with each failure turned into a kind the app can act on.
import { retryAfterMsOf } from '../internal/retry-after.ts';
import { fetchWithTimeLimit, TransportFailure, type FetchLike, type TextReply } from '../internal/timed-fetch.ts';
import { isRecord, parseJsonRecord, type UnknownRecord } from '../internal/values.ts';
import type { SignInErrorCode } from '../server/reply.ts';
import { SplitwiseLinkError, type SplitwiseLinkErrorKind } from './errors.ts';

const KIND_OF_SERVER_CODE: Record<SignInErrorCode, SplitwiseLinkErrorKind> = {
  methodNotAllowed: 'misconfigured',
  badRequest: 'misconfigured',
  returnUrlNotAllowed: 'misconfigured',
  notSignedIn: 'notSignedIn',
  loginCheckFailed: 'loginCheckFailed',
  expired: 'expired',
  signInRefused: 'signInRefused',
  timeout: 'timeout',
  unreachable: 'unreachable',
  busy: 'busy',
  down: 'down',
  unexpectedReply: 'unexpectedReply',
  misconfigured: 'misconfigured',
  serverError: 'down',
};

/** For replies that are not from the sign-in server itself, such as a gateway in front of it. */
function kindOfStatus(status: number): SplitwiseLinkErrorKind {
  if (status === 401) return 'notSignedIn';
  if (status === 404 || status === 405) return 'misconfigured';
  if (status === 429) return 'busy';
  return status >= 500 ? 'down' : 'unexpectedReply';
}

export async function callSignInServer(options: {
  fetch: FetchLike;
  serverUrl: string;
  headers: Record<string, string>;
  body: UnknownRecord;
  timeoutMs: number;
}): Promise<UnknownRecord> {
  let response: TextReply;
  try {
    response = await fetchWithTimeLimit({
      fetch: options.fetch,
      url: options.serverUrl,
      init: { method: 'POST', headers: { ...options.headers, 'Content-Type': 'application/json' }, body: JSON.stringify(options.body) },
      timeoutMs: options.timeoutMs,
    });
  } catch (error) {
    if (!(error instanceof TransportFailure)) throw error;
    const kind = error.reason === 'timeout' ? 'timeout' : 'unreachable';
    throw new SplitwiseLinkError(kind, `The sign-in server request failed: ${kind}`);
  }

  const reply = parseJsonRecord(response.text);
  if (response.isOk && reply) return reply;
  const serverError = reply && isRecord(reply['error']) ? reply['error'] : {};
  const code = serverError['code'];
  const isKnownCode = typeof code === 'string' && Object.prototype.hasOwnProperty.call(KIND_OF_SERVER_CODE, code);
  const kind = isKnownCode ? KIND_OF_SERVER_CODE[code as SignInErrorCode] : response.isOk ? 'unexpectedReply' : kindOfStatus(response.status);
  throw new SplitwiseLinkError(kind, `The sign-in server answered ${response.status}${isKnownCode ? ` ${code}` : ''}`, {
    retryAfterMs: retryAfterMsOf(response.headers.get('Retry-After')),
  });
}
