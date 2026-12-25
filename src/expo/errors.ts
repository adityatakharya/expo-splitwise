import { hasErrorMarker, type SplitwiseErrorKind } from '../errors.ts';

export type SplitwiseLinkErrorKind =
  | 'notSignedIn'
  | 'expired'
  | 'timeout'
  | 'unreachable'
  | 'busy'
  | 'down'
  | 'misconfigured'
  | 'signInRefused'
  | 'loginCheckFailed'
  | 'unexpectedReply'
  | 'storageFailed';

const LINK_ERROR_MARKER = Symbol.for('expo-splitwise.SplitwiseLinkError');

export class SplitwiseLinkError extends Error {
  readonly [LINK_ERROR_MARKER] = true;
  readonly kind: SplitwiseLinkErrorKind;
  readonly retryAfterMs: number | undefined;

  constructor(kind: SplitwiseLinkErrorKind, message: string, details: { retryAfterMs?: number | undefined; cause?: unknown } = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = 'SplitwiseLinkError';
    this.kind = kind;
    this.retryAfterMs = details.retryAfterMs;
  }
}

export function isSplitwiseLinkError(error: unknown, ...kinds: SplitwiseLinkErrorKind[]): error is SplitwiseLinkError {
  if (!(error instanceof SplitwiseLinkError) && !hasErrorMarker(error, LINK_ERROR_MARKER)) return false;
  return kinds.length === 0 || kinds.includes((error as SplitwiseLinkError).kind);
}

/** Failures that may pass by themselves, so an approval already given is kept for the next try. */
export const TEMPORARY_LINK_KINDS: SplitwiseLinkErrorKind[] = ['timeout', 'unreachable', 'busy', 'down', 'storageFailed'];

/** How a failed Splitwise call at the last step of linking is reported. */
export const LINK_KIND_OF_API_ERROR: Partial<Record<SplitwiseErrorKind, SplitwiseLinkErrorKind>> = {
  timeout: 'timeout',
  unreachable: 'unreachable',
  busy: 'busy',
  down: 'down',
  accessEnded: 'signInRefused',
  forbidden: 'signInRefused',
};
