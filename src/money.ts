// Money is a whole number of hundredths of the currency unit in every currency, because Splitwise accepts at most two
// decimal places. 12.50 dollars is 1250, and 500 yen is 50000.
import { SplitwiseInputError } from './errors.ts';
import { isNonNegativeInteger } from './internal/values.ts';

const HUNDREDTHS_PER_UNIT = 100;

export function requireHundredths(value: unknown, name: string): number {
  if (!isNonNegativeInteger(value)) {
    throw new SplitwiseInputError('badAmount', `${name} must be a whole number of hundredths, not negative`);
  }
  return value;
}

/** 1250 becomes "12.50". */
export function hundredthsToText(hundredths: number): string {
  requireHundredths(hundredths, 'The amount');
  const remainder = hundredths % HUNDREDTHS_PER_UNIT;
  return `${(hundredths - remainder) / HUNDREDTHS_PER_UNIT}.${String(remainder).padStart(2, '0')}`;
}

/** "12.5" becomes 1250. Refuses signs, commas, exponents and more than two decimal places. */
export function textToHundredths(text: string): number {
  const match = typeof text === 'string' ? /^(\d+)(?:\.(\d{1,2}))?$/.exec(text) : null;
  const hundredths = match ? Number(match[1]) * HUNDREDTHS_PER_UNIT + Number((match[2] ?? '').padEnd(2, '0')) : Number.NaN;
  if (!Number.isSafeInteger(hundredths)) {
    throw new SplitwiseInputError('badAmount', 'The amount must be digits with at most two decimal places, such as "12.50"');
  }
  return hundredths;
}
