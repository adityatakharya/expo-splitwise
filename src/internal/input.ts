import { SplitwiseInputError } from '../errors.ts';
import { toQueryString } from './encoding.ts';
import { hasText, isNonNegativeInteger, isPositiveInteger, isRecord, type UnknownRecord } from './values.ts';

export function requireId(value: unknown, name: string): number {
  if (!isPositiveInteger(value)) throw new SplitwiseInputError('badId', `${name} must be a positive whole number`);
  return value;
}

/** For the places where Splitwise uses group 0 to mean "outside any group". */
export function requireGroupIdOrNone(value: unknown): number {
  if (!isNonNegativeInteger(value)) throw new SplitwiseInputError('badId', 'groupId must be a positive whole number, or 0 for no group');
  return value;
}

export function requireText(value: unknown, name: string): string {
  if (!hasText(value)) throw new SplitwiseInputError('badText', `${name} must not be blank`);
  return value;
}

export function requireCount(value: unknown, name: string, smallest: number): number {
  if (!isNonNegativeInteger(value) || value < smallest) throw new SplitwiseInputError('badNumber', `${name} must be a whole number, at least ${smallest}`);
  return value;
}

/** The longest delay a timer accepts. A larger one overflows and fires at once. */
const LONGEST_TIMEOUT_MS = 2 ** 31 - 1;

export function requireTimeout(value: unknown, name: string): number {
  const timeoutMs = requireCount(value, name, 1);
  if (timeoutMs > LONGEST_TIMEOUT_MS) throw new SplitwiseInputError('badNumber', `${name} must be at most ${LONGEST_TIMEOUT_MS}`);
  return timeoutMs;
}

/** An ISO 8601 date or date and time that exists in the calendar. */
export function requireDate(value: unknown, name: string): string {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})(T.+)?$/.exec(value) : null;
  if (match) {
    const [text, year, month, day] = match;
    const calendarDay = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    // Date rolls 30 February over to March, so the day is compared after building it.
    const isRealDay = calendarDay.getUTCMonth() === Number(month) - 1 && calendarDay.getUTCDate() === Number(day);
    if (isRealDay && Number.isFinite(Date.parse(text))) return text;
  }
  throw new SplitwiseInputError('badDate', `${name} must be an ISO 8601 date, such as 2030-01-31T12:00:00Z`);
}

export type AnyRequest = {
  method: 'GET' | 'POST';
  /** The part of the address after the API's version, such as `get_main_data` or `get_user/1001`. */
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  /** Sent as JSON, with the field names as Splitwise writes them. POST only. */
  body?: UnknownRecord;
  /**
   * Returns the reply even when it lists errors, for a call that explains itself in its reply, such as parse_sentence.
   * Then check the reply's `error`, `errors` or `valid` yourself. Other failures still throw.
   */
  shouldAllowErrors?: boolean;
};

/** A name, then at most one id, so that a path can never leave the API's address or carry a query. */
const API_PATH_PATTERN = /^[a-z_]+(\/[0-9]+)?$/;

/** Checks a request the caller wrote, so that nothing unusable reaches the network code. */
export function requireAnyRequest(request: AnyRequest) {
  const refuse = (message: string) => new SplitwiseInputError('badRequest', message);
  if (!isRecord(request)) throw refuse('A request is required');
  const { method, path, query, body, shouldAllowErrors = false } = request;
  if (method !== 'GET' && method !== 'POST') throw refuse('method must be GET or POST');
  if (typeof path !== 'string' || !API_PATH_PATTERN.test(path)) throw refuse('path must be a name such as get_main_data, optionally followed by / and an id');
  if (body !== undefined && (method === 'GET' || !isRecord(body))) throw refuse('body must be an object, and only a POST has one');
  if (query !== undefined && !isRecord(query)) throw refuse('query must be an object');
  const textQuery = query && Object.fromEntries(Object.entries(query).map(([name, value]) => {
    if (value !== undefined && !['string', 'number', 'boolean'].includes(typeof value)) throw refuse('query values must be text, numbers or booleans');
    return [name, value === undefined ? undefined : String(value)];
  }));
  try {
    toQueryString(textQuery ?? {});
    JSON.stringify(body);
  } catch {
    throw refuse('query or body cannot be encoded');
  }
  return { method, path, query: textQuery, body, shouldAllowErrors: shouldAllowErrors === true };
}

/** A list whose entries are all objects, for callers without type checking. */
export function requireRecords(value: unknown, code: 'badShares' | 'badPerson', name: string): void {
  if (!Array.isArray(value) || !value.every(isRecord)) throw new SplitwiseInputError(code, `${name} must be a list of objects`);
}
