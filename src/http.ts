import { SplitwiseError, SplitwiseInputError, splitwiseReasonsOf, type SplitwiseErrorKind } from './errors.ts';
import { SPLITWISE_API_URL } from './internal/constants.ts';
import { toQueryString } from './internal/encoding.ts';
import { multipartBodyOf, requireReadableReceipt, type Receipt } from './internal/expense-body.ts';
import { redactedError, redactText } from './internal/redact.ts';
import { retryAfterMsOf } from './internal/retry-after.ts';
import { fetchWithTimeLimit, TransportFailure, type FetchLike, type TextReply } from './internal/timed-fetch.ts';
import { parseJsonRecord, runIgnoringFailure, type UnknownRecord } from './internal/values.ts';

export const DEFAULT_READ_RETRIES = 2;
export const MOST_READ_RETRIES = 5;
const MAX_BUSY_RETRIES = 1;
const FIRST_RETRY_DELAY_MS = 500;
const DEFAULT_BUSY_WAIT_MS = 2_000;
/** A longer wait than this is handed back to the app instead of holding the call open. */
const LONGEST_BUSY_WAIT_MS = 10_000;

/** Expo's own fetch refuses React Native's { uri, name, type } files with this text, before anything is sent. */
const EXPO_FORM_REFUSAL = 'Unsupported FormDataPart';

export type Sleep = (delayMs: number, signal?: AbortSignal) => Promise<void>;

/** One HTTP attempt that has ended. It carries no query, body, token or reply. */
export type CallEvent = {
  method: 'GET' | 'POST';
  path: string;
  /** 1 for the first attempt, higher for each retry. */
  attempt: number;
  durationMs: number;
  status?: number;
  errorKind?: SplitwiseErrorKind;
};

export type HttpSettings = {
  fetch: FetchLike;
  sleep: Sleep;
  random: () => number;
  timeoutMs: number;
  maxReadRetries: number;
  onCall?: ((event: CallEvent) => unknown) | undefined;
};

export type SplitwiseRequest<Result> = {
  /** A GET only reads and may be repeated. A POST changes data and is sent exactly once. */
  method: 'GET' | 'POST';
  path: string;
  query?: Record<string, string | number | undefined> | undefined;
  body?: UnknownRecord | undefined;
  /** A file, which turns the body into a multipart form. */
  receipt?: Receipt | undefined;
  accessToken: string | null;
  signal?: AbortSignal | undefined;
  /** Values besides the token that must never show up in an error. */
  secrets?: string[] | undefined;
  /** For a call that can partly work: the reply is read even when it also lists errors. */
  isPartlyDone?: ((reply: UnknownRecord) => boolean) | undefined;
  /** `clean` cuts secrets out of text taken from the reply. */
  readReply: (reply: UnknownRecord, clean: (text: string) => string) => Result;
};

/** Thrown by a reply reader when a success lacks what the call needs. */
export class ReplyShapeError extends Error {}

export const defaultSleep: Sleep = (delayMs, signal) =>
  new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal?.addEventListener('abort', finish);
  });

function kindOfStatus(status: number): SplitwiseErrorKind {
  if (status === 401) return 'accessEnded';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'notFound';
  if (status === 429) return 'busy';
  if (status >= 500) return 'down';
  return status >= 400 ? 'refused' : 'unexpectedReply';
}

function hasContent(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (typeof value === 'object') return Object.values(value).some(hasContent);
  return true;
}

/** Splitwise can answer 200 and still have refused: the reply then lists errors or says `success: false`. */
function isRefusal(reply: UnknownRecord): boolean {
  return hasContent(reply['errors']) || hasContent(reply['error']) || reply['success'] === false;
}

const UNKNOWN_OUTCOME_KINDS: SplitwiseErrorKind[] = ['timeout', 'unreachable', 'cancelled', 'down', 'unexpectedReply'];

function failureOf(
  request: SplitwiseRequest<unknown>,
  kind: SplitwiseErrorKind,
  message: string,
  details: { status?: number; splitwiseReason?: string; retryAfterMs?: number | undefined; cause?: unknown; wasSent?: boolean } = {},
): SplitwiseError {
  const mayHaveBeenApplied = request.method === 'POST' && details.wasSent !== false && UNKNOWN_OUTCOME_KINDS.includes(kind);
  return new SplitwiseError(kind, message, { ...details, mayHaveBeenApplied });
}

function cancelledBeforeSending(request: SplitwiseRequest<unknown>): SplitwiseError {
  return failureOf(request, 'cancelled', 'The call was cancelled', { wasSent: false });
}

type EncodedBody = { body?: string | FormData; contentType?: string };

/** The body as sent. For a form, fetch must write the Content-Type itself, because it holds the boundary. */
function encodedBodyOf({ body, receipt }: SplitwiseRequest<unknown>): EncodedBody {
  if (!body) return {};
  return receipt === undefined ? { body: JSON.stringify(body), contentType: 'application/json' } : { body: multipartBodyOf(body, receipt) };
}

/** `answer` is given the status as soon as there is one, for the call's observer. */
async function sendOnce<Result>(settings: HttpSettings, request: SplitwiseRequest<Result>, encoded: EncodedBody, answer: { status?: number }): Promise<Result> {
  const query = request.query ? toQueryString(request.query) : '';
  // The query is cut too, because a network library may repeat the whole address in its error.
  const secrets = [request.accessToken, query, ...(request.secrets ?? [])];
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (request.accessToken) headers['Authorization'] = `Bearer ${request.accessToken}`;
  const { body, contentType } = encoded;
  if (contentType) headers['Content-Type'] = contentType;

  let response: TextReply;
  try {
    response = await fetchWithTimeLimit({
      fetch: settings.fetch,
      url: `${SPLITWISE_API_URL}/${request.path}${query ? `?${query}` : ''}`,
      init: { method: request.method, headers, ...(body === undefined ? {} : { body }) },
      timeoutMs: settings.timeoutMs,
      signal: request.signal,
    });
  } catch (error) {
    if (!(error instanceof TransportFailure)) throw error;
    if (error.cause instanceof Error && error.cause.message.includes(EXPO_FORM_REFUSAL)) {
      throw new SplitwiseInputError('badReceipt', "This app's fetch cannot send { uri, name, type }. Give receipt a File from expo-file-system");
    }
    const messages = { timeout: 'Splitwise did not answer in time', unreachable: 'Splitwise could not be reached', cancelled: 'The call was cancelled' };
    throw failureOf(request, error.reason, messages[error.reason], {
      wasSent: error.wasSent,
      cause: error.cause === undefined ? undefined : redactedError(error.cause, secrets),
    });
  }

  const reply = parseJsonRecord(response.text);
  const clean = (text: string) => redactText(text, secrets);
  const splitwiseReason = clean(splitwiseReasonsOf(reply).join(' '));
  const because = splitwiseReason ? `: ${splitwiseReason}` : '';
  const { status } = response;
  answer.status = status;
  // Splitwise documents a partly done reply with status 200 or 400 only.
  const isPartlyDone = reply !== null && (response.isOk || status === 400) && (request.isPartlyDone?.(reply) ?? false);

  if (!response.isOk && !isPartlyDone) {
    throw failureOf(request, kindOfStatus(status), `Splitwise answered ${status}${because}`, {
      status,
      splitwiseReason,
      retryAfterMs: retryAfterMsOf(response.headers.get('Retry-After')),
    });
  }
  if (!reply) throw failureOf(request, 'unexpectedReply', `Splitwise answered ${status} without a JSON object`, { status });
  if (!isPartlyDone && isRefusal(reply)) {
    throw failureOf(request, 'refused', `Splitwise refused the request${because}`, { status, splitwiseReason });
  }
  try {
    return request.readReply(reply, clean);
  } catch (error) {
    if (!(error instanceof ReplyShapeError)) throw error;
    throw failureOf(request, 'unexpectedReply', `Splitwise's reply ${error.message}`, { status });
  }
}

/** How long to wait before repeating a failed read, or null when it must not be repeated. */
function retryDelayMsOf(error: unknown, retries: { transient: number; busy: number }, settings: HttpSettings): number | null {
  const { maxReadRetries, random } = settings;
  if (!(error instanceof SplitwiseError) || maxReadRetries === 0) return null;
  if (error.kind === 'busy') {
    const waitMs = error.retryAfterMs ?? DEFAULT_BUSY_WAIT_MS;
    if (retries.busy >= MAX_BUSY_RETRIES || waitMs > LONGEST_BUSY_WAIT_MS) return null;
    retries.busy += 1;
    return waitMs;
  }
  const isTransient = error.kind === 'unreachable' || error.kind === 'timeout' || error.kind === 'down';
  if (!isTransient || retries.transient >= maxReadRetries) return null;
  const longestDelayMs = FIRST_RETRY_DELAY_MS * 2 ** retries.transient;
  retries.transient += 1;
  // Jitter keeps many phones that failed together from all returning at the same moment.
  return longestDelayMs / 2 + (random() * longestDelayMs) / 2;
}

/** Waits, but stops waiting as soon as the caller cancels, even if `sleep` does not watch the signal. */
export async function waitUnlessCancelled(sleep: Sleep, delayMs: number, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return sleep(delayMs);
  let stopWaiting = () => {};
  const cancelled = new Promise<void>((resolve) => {
    stopWaiting = resolve;
  });
  signal.addEventListener('abort', stopWaiting);
  try {
    if (!signal.aborted) await Promise.race([sleep(delayMs, signal), cancelled]);
  } finally {
    signal.removeEventListener('abort', stopWaiting);
  }
}

function reportAttempt(
  settings: HttpSettings,
  request: SplitwiseRequest<unknown>,
  attempt: { number: number; startedAtMs: number; status?: number | undefined; error?: unknown },
): void {
  const { onCall } = settings;
  if (!onCall) return;
  const event: CallEvent = {
    method: request.method,
    path: request.path,
    attempt: attempt.number,
    durationMs: Math.max(0, Date.now() - attempt.startedAtMs),
    ...(attempt.status === undefined ? {} : { status: attempt.status }),
    ...(attempt.error instanceof SplitwiseError ? { errorKind: attempt.error.kind } : {}),
  };
  runIgnoringFailure(() => onCall(event));
}

export async function callSplitwise<Result>(settings: HttpSettings, request: SplitwiseRequest<Result>): Promise<Result> {
  const retries = { transient: 0, busy: 0 };
  // Both can refuse the input, which must happen before an attempt is counted.
  if (request.receipt !== undefined) await requireReadableReceipt(request.receipt);
  const encoded = encodedBodyOf(request);
  for (let number = 1; ; number += 1) {
    if (request.signal?.aborted) throw cancelledBeforeSending(request);
    const startedAtMs = Date.now();
    const answer: { status?: number } = {};
    try {
      const result = await sendOnce(settings, request, encoded, answer);
      reportAttempt(settings, request, { number, startedAtMs, status: answer.status });
      return result;
    } catch (error) {
      if (error instanceof SplitwiseInputError) throw error; // nothing was sent
      reportAttempt(settings, request, { number, startedAtMs, status: answer.status, error });
      const delayMs = request.method === 'GET' ? retryDelayMsOf(error, retries, settings) : null;
      if (delayMs === null) throw error;
      await waitUnlessCancelled(settings.sleep, delayMs, request.signal);
    }
  }
}
