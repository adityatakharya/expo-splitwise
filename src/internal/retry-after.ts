const MILLISECONDS_PER_SECOND = 1000;

/** The Retry-After header as a wait, whether it holds seconds or an HTTP date. Undefined when it holds neither. */
export function retryAfterMsOf(header: string | null, nowMs: number = Date.now()): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    const waitMs = Number(value) * MILLISECONDS_PER_SECOND;
    return Number.isSafeInteger(waitMs) ? waitMs : undefined;
  }
  // An HTTP date always names its day or month; without this check a stray number would be read as a year.
  const dateMs = /[A-Za-z]{3}/.test(value) ? Date.parse(value) : Number.NaN;
  return Number.isFinite(dateMs) ? Math.max(0, dateMs - nowMs) : undefined;
}
