import { SplitwiseInputError } from './errors.ts';
import { requireDate, requireId, requireRecords, requireText } from './internal/input.ts';
import { personFields, type NamedPersonInput } from './internal/people.ts';
import { isPositiveInteger, isRecord } from './internal/values.ts';
import { requireHundredths } from './money.ts';

export type ExpensePerson = NamedPersonInput;

export type ExpenseShare = { person: ExpensePerson; paidInHundredths: number; owedInHundredths: number };

function requireUniqueIds(userIds: number[]): void {
  userIds.forEach((userId) => requireId(userId, 'userId'));
  if (new Set(userIds).size !== userIds.length) throw new SplitwiseInputError('duplicatePerson', 'A person is listed twice');
}

/** Shares for people who each owe a set amount, all paid by one person, who may owe nothing. */
export function exactShares(split: {
  costInHundredths: number;
  paidByUserId: number;
  owed: { userId: number; owedInHundredths: number }[];
}): ExpenseShare[] {
  if (!isRecord(split)) throw new SplitwiseInputError('badShares', 'A split is required');
  const { costInHundredths, paidByUserId, owed } = split;
  requireRecords(owed, 'badShares', 'owed');
  requireHundredths(costInHundredths, 'costInHundredths');
  requireId(paidByUserId, 'paidByUserId');
  requireUniqueIds(owed.map((entry) => entry.userId));
  const isPayerListed = owed.some((entry) => entry.userId === paidByUserId);
  const entries = isPayerListed ? owed : [...owed, { userId: paidByUserId, owedInHundredths: 0 }];
  const shares = entries.map(({ userId, owedInHundredths }) => ({
    person: { userId },
    paidInHundredths: userId === paidByUserId ? costInHundredths : 0,
    owedInHundredths,
  }));
  checkShares({ costInHundredths, shares });
  return shares;
}

/**
 * The cost split as evenly as the currency allows. Leftover units go one each to the first people.
 * Use smallestUnitInHundredths 100 for a currency without decimals, such as yen.
 */
export function equalShares(split: {
  costInHundredths: number;
  userIds: number[];
  paidByUserId: number;
  smallestUnitInHundredths?: number;
}): ExpenseShare[] {
  if (!isRecord(split)) throw new SplitwiseInputError('badShares', 'A split is required');
  const { costInHundredths, userIds, paidByUserId, smallestUnitInHundredths = 1 } = split;
  requireHundredths(costInHundredths, 'costInHundredths');
  if (!isPositiveInteger(smallestUnitInHundredths) || costInHundredths % smallestUnitInHundredths !== 0) {
    throw new SplitwiseInputError('badAmount', 'costInHundredths must be a multiple of smallestUnitInHundredths');
  }
  if (!Array.isArray(userIds) || userIds.length === 0) throw new SplitwiseInputError('badShares', 'An expense needs at least one person');
  const unitCount = costInHundredths / smallestUnitInHundredths;
  const leftoverUnits = unitCount % userIds.length;
  const unitsEach = (unitCount - leftoverUnits) / userIds.length;
  const owed = userIds.map((userId, index) => ({
    userId,
    owedInHundredths: (unitsEach + (index < leftoverUnits ? 1 : 0)) * smallestUnitInHundredths,
  }));
  return exactShares({ costInHundredths, paidByUserId, owed });
}

function identityOf(person: ExpensePerson): string {
  const fields = personFields(person, { isNameRequired: true });
  return 'user_id' in fields ? `id:${String(fields['user_id'])}` : `email:${String(fields['email']).trim().toLowerCase()}`;
}

/** Refuses an expense Splitwise would refuse, or would record wrongly, before anything is sent. */
export function checkShares(expense: {
  costInHundredths: number;
  shares: ExpenseShare[];
  description?: string | undefined;
  date?: string | undefined;
}): void {
  if (!isRecord(expense)) throw new SplitwiseInputError('badShares', 'An expense is required');
  const { costInHundredths, shares, description, date } = expense;
  requireHundredths(costInHundredths, 'costInHundredths');
  if (description !== undefined) requireText(description, 'description');
  if (date !== undefined) requireDate(date, 'date');
  if (!Array.isArray(shares) || shares.length === 0) throw new SplitwiseInputError('badShares', 'An expense needs at least one person');

  const identities = new Set<string>();
  let paidTotal = 0;
  let owedTotal = 0;
  for (const share of shares) {
    if (!isRecord(share)) throw new SplitwiseInputError('badShares', 'Each share needs a person and two amounts');
    const identity = identityOf(share.person);
    if (identities.has(identity)) throw new SplitwiseInputError('duplicatePerson', 'A person is listed twice');
    identities.add(identity);
    paidTotal += requireHundredths(share.paidInHundredths, 'paidInHundredths');
    owedTotal += requireHundredths(share.owedInHundredths, 'owedInHundredths');
  }
  if (paidTotal !== costInHundredths || owedTotal !== costInHundredths) {
    throw new SplitwiseInputError('badShares', `Shares must add up to the cost: paid ${paidTotal}, owed ${owedTotal}, cost ${costInHundredths}`);
  }
}
