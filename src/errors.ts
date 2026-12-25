import { isRecord } from './internal/values.ts';

export type SplitwiseErrorKind =
  | 'notLinked'
  | 'accessEnded'
  | 'forbidden'
  | 'notFound'
  | 'busy'
  | 'down'
  | 'refused'
  | 'timeout'
  | 'unreachable'
  | 'cancelled'
  | 'unexpectedReply';

// The same symbol is found by every copy of this package, so an error from one copy is recognised by another.
const SPLITWISE_ERROR_MARKER = Symbol.for('expo-splitwise.SplitwiseError');
const INPUT_ERROR_MARKER = Symbol.for('expo-splitwise.SplitwiseInputError');

export function hasErrorMarker(error: unknown, marker: symbol): boolean {
  return typeof error === 'object' && error !== null && marker in error;
}

export class SplitwiseError extends Error {
  readonly [SPLITWISE_ERROR_MARKER] = true;
  readonly kind: SplitwiseErrorKind;
  /** The HTTP status, when Splitwise answered. */
  readonly status: number | undefined;
  /** Splitwise's own words, or an empty string. */
  readonly splitwiseReason: string;
  readonly retryAfterMs: number | undefined;
  /** True when a change may have reached Splitwise even though the call failed. Check before sending it again. */
  readonly mayHaveBeenApplied: boolean;

  constructor(
    kind: SplitwiseErrorKind,
    message: string,
    details: {
      status?: number | undefined;
      splitwiseReason?: string | undefined;
      retryAfterMs?: number | undefined;
      mayHaveBeenApplied?: boolean | undefined;
      cause?: unknown;
    } = {},
  ) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = 'SplitwiseError';
    this.kind = kind;
    this.status = details.status;
    this.splitwiseReason = details.splitwiseReason ?? '';
    this.retryAfterMs = details.retryAfterMs;
    this.mayHaveBeenApplied = details.mayHaveBeenApplied ?? false;
  }
}

/** With no kinds, true for any SplitwiseError; otherwise only for those kinds. */
export function isSplitwiseError(error: unknown, ...kinds: SplitwiseErrorKind[]): error is SplitwiseError {
  if (!(error instanceof SplitwiseError) && !hasErrorMarker(error, SPLITWISE_ERROR_MARKER)) return false;
  return kinds.length === 0 || kinds.includes((error as SplitwiseError).kind);
}

export type SplitwiseInputErrorCode =
  | 'badId'
  | 'badAmount'
  | 'badShares'
  | 'duplicatePerson'
  | 'badPerson'
  | 'badText'
  | 'badDate'
  | 'badNumber'
  | 'badReference'
  | 'badAccessToken'
  | 'badSetting'
  | 'nothingToChange'
  | 'badReceipt'
  | 'badRequest'
  | 'alreadySending';

/** Input that was refused before anything was sent. */
export class SplitwiseInputError extends Error {
  readonly [INPUT_ERROR_MARKER] = true;
  readonly code: SplitwiseInputErrorCode;

  constructor(code: SplitwiseInputErrorCode, message: string) {
    super(message);
    this.name = 'SplitwiseInputError';
    this.code = code;
  }
}

export function isSplitwiseInputError(error: unknown): error is SplitwiseInputError {
  return error instanceof SplitwiseInputError || hasErrorMarker(error, INPUT_ERROR_MARKER);
}

function collectReasons(value: unknown, reasons: string[]): void {
  if (typeof value === 'string') {
    if (value.trim()) reasons.push(value.trim());
  } else if (Array.isArray(value)) {
    for (const item of value) collectReasons(item, reasons);
  } else if (isRecord(value)) {
    for (const item of Object.values(value)) collectReasons(item, reasons);
  }
}

/** Splitwise gives reasons as text, a list, or lists grouped by field, under `errors` or `error`. */
export function splitwiseReasonsOf(payload: unknown): string[] {
  if (!isRecord(payload)) return [];
  const reasons: string[] = [];
  collectReasons(payload['errors'], reasons);
  if (typeof payload['error'] === 'string') collectReasons(payload['error'], reasons);
  return reasons;
}
