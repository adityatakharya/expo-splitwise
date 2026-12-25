import { SplitwiseInputError } from '../errors.ts';
import { hundredthsToText, requireHundredths } from '../money.ts';
import { checkShares, exactShares, type ExpenseShare } from '../shares.ts';
import type { RepeatInterval } from '../types.ts';
import { requireDate, requireGroupIdOrNone, requireId, requireText } from './input.ts';
import { flattenUsers, personFields } from './people.ts';
import { hasText, isRecord, type UnknownRecord } from './values.ts';

/** A receipt photo or PDF: a Blob or File, or the `{ uri, name, type }` form React Native's FormData takes. */
export type Receipt = Blob | { uri: string; name: string; type: string };

type ExpenseDetails = {
  /** The notes. */
  details?: string;
  /** ISO 8601. */
  date?: string;
  repeatInterval?: RepeatInterval;
  /** A code from currencies.list, such as USD. Give it on every new expense: without it, Splitwise picks the currency. */
  currencyCode?: string;
  /** A subcategory id from categories.list. */
  categoryId?: number;
  /** A photo or PDF of the receipt, but not a HEIC photo. Splitwise's API documentation does not describe this field. */
  receipt?: Receipt;
};

/** A new expense, with either each person's shares, or Splitwise's own equal split of a group paid by you. */
export type NewExpense = ExpenseDetails & {
  costInHundredths: number;
  description: string;
  /** 0 for an expense outside any group. */
  groupId: number;
  /** Records a payment between two people: give it the shares from paymentShares. Splitwise does not document this for creating: check `payment` on the reply. */
  isPayment?: true;
} & ({ shares: ExpenseShare[]; shouldSplitEqually?: never } | { shouldSplitEqually: true; shares?: never });

/** Only the fields given are changed. Shares, when given, replace all earlier shares and need the cost. */
export type ExpenseChanges = ExpenseDetails & {
  costInHundredths?: number;
  description?: string;
  groupId?: number;
  shares?: ExpenseShare[];
};

const REPEAT_INTERVALS: readonly string[] = ['never', 'weekly', 'fortnightly', 'monthly', 'yearly'];

const RECEIPT_TYPE_PATTERN = /^(image\/|application\/pdf$)/;
/** The photo format of iPhones, which is not among the files Splitwise accepts. */
const HEIC_TYPE_PATTERN = /^image\/hei[cf]/i;
const HEIC_NAME_PATTERN = /\.(heic|heif|hif)$/i;

/** The file endings Splitwise accepts for the types whose name differs from their ending. */
const ENDING_OF_TYPE: Readonly<Record<string, string | undefined>> = { 'image/jpeg': 'jpg', 'application/pdf': 'pdf' };

/** Splitwise judges a file by the ending of its name, so a name without one gets the ending of the file's type. */
function fileNameOf(name: string, type: string): string {
  if (/\.[A-Za-z0-9]+$/.test(name)) return name;
  const mainType = type.split(';')[0]?.trim().toLowerCase() ?? '';
  const ending = ENDING_OF_TYPE[mainType] ?? mainType.split('/')[1];
  if (!ending) throw new SplitwiseInputError('badReceipt', 'A receipt needs a type such as image/jpeg, or a file name with an ending such as .jpg');
  return `${name}.${ending}`;
}

const isBlob = (value: unknown): value is Blob => typeof Blob !== 'undefined' && value instanceof Blob;

function isHeic(receipt: unknown): boolean {
  if (!isRecord(receipt) && !isBlob(receipt)) return false;
  const { name, type } = receipt as { name?: unknown; type?: unknown };
  return (typeof type === 'string' && HEIC_TYPE_PATTERN.test(type)) || (typeof name === 'string' && HEIC_NAME_PATTERN.test(name));
}

function checkReceipt(receipt: unknown): void {
  if (receipt === undefined) return;
  if (isHeic(receipt)) throw new SplitwiseInputError('badReceipt', 'Splitwise does not accept HEIC photos. Convert the receipt to JPEG first');
  if (isBlob(receipt)) {
    if (receipt.size > 0 && (!receipt.type || RECEIPT_TYPE_PATTERN.test(receipt.type))) return; // a Blob often has no type
  } else if (isRecord(receipt)) {
    const { uri, name, type } = receipt;
    if (hasText(uri) && hasText(name) && hasText(type) && RECEIPT_TYPE_PATTERN.test(type)) return;
  }
  throw new SplitwiseInputError('badReceipt', 'receipt must be an image or a PDF, as a Blob that is not empty or as { uri, name, type }');
}

/** A file cannot travel in JSON, so with a receipt every other field is sent as text beside it. */
export function multipartBodyOf(fields: UnknownRecord, receipt: Receipt): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined) form.append(name, String(value));
  }
  // React Native's FormData also takes the `{ uri, name, type }` form, which the web's types do not describe.
  if (isBlob(receipt)) {
    form.append('receipt', receipt, fileNameOf((receipt as Partial<File>).name || 'receipt', receipt.type));
  } else {
    // Only a plain object is copied: a file object would lose the methods that read it.
    const isPlain = Object.getPrototypeOf(receipt) === Object.prototype;
    const named = isPlain ? { ...receipt, name: fileNameOf(receipt.name, receipt.type) } : receipt;
    form.append('receipt', named as unknown as Blob);
  }
  // The web's FormData turns an object it does not know into text, and Splitwise would save an expense with no photo.
  if (typeof form.get === 'function' && typeof form.get('receipt') === 'string') {
    throw new SplitwiseInputError('badReceipt', 'Only React Native can send { uri, name, type }. Give receipt a Blob or File here');
  }
  return form;
}

/** Reads the file once before sending, so that a deleted photo is not mistaken for a lost connection. */
export async function requireReadableReceipt(receipt: Receipt): Promise<void> {
  const file = receipt as { bytes?: () => unknown; arrayBuffer?: () => unknown };
  try {
    // React Native's own files have neither method, and are read by its network code.
    if (typeof file.arrayBuffer === 'function') await file.arrayBuffer();
    else if (typeof file.bytes === 'function') await file.bytes();
  } catch {
    throw new SplitwiseInputError('badReceipt', 'The receipt file cannot be read');
  }
}

/** The receipt is checked here and sent apart from these fields. */
function commonFields(expense: ExpenseChanges & { isPayment?: true }): UnknownRecord {
  const { costInHundredths, description, groupId, details, date, repeatInterval, currencyCode, categoryId } = expense;
  checkReceipt(expense.receipt);
  if (details !== undefined && typeof details !== 'string') throw new SplitwiseInputError('badText', 'details must be text');
  if (repeatInterval !== undefined && !REPEAT_INTERVALS.includes(repeatInterval)) {
    throw new SplitwiseInputError('badText', `repeatInterval must be one of ${REPEAT_INTERVALS.join(', ')}`);
  }
  // Undefined values are dropped when the body is turned into JSON.
  return {
    cost: costInHundredths === undefined ? undefined : hundredthsToText(requireHundredths(costInHundredths, 'costInHundredths')),
    description: description === undefined ? undefined : requireText(description, 'description'),
    group_id: groupId === undefined ? undefined : requireGroupIdOrNone(groupId),
    details,
    date: date === undefined ? undefined : requireDate(date, 'date'),
    repeat_interval: repeatInterval,
    currency_code: currencyCode === undefined ? undefined : requireText(currencyCode, 'currencyCode'),
    category_id: categoryId === undefined ? undefined : requireId(categoryId, 'categoryId'),
    payment: expense.isPayment === true ? true : undefined,
  };
}

function shareFields(shares: ExpenseShare[]): UnknownRecord {
  return flattenUsers(
    shares.map((share) => ({
      ...personFields(share.person, { isNameRequired: true }),
      paid_share: hundredthsToText(share.paidInHundredths),
      owed_share: hundredthsToText(share.owedInHundredths),
    })),
  );
}

/** A payment that leaves the payer owing part of it, or that names more people, would settle the wrong amount. */
function requirePaymentShares(expense: NewExpense): void {
  const { costInHundredths, shares } = expense;
  const isPayer = (share: ExpenseShare) => share.paidInHundredths === costInHundredths && share.owedInHundredths === 0;
  const isReceiver = (share: ExpenseShare) => share.paidInHundredths === 0 && share.owedInHundredths === costInHundredths;
  if (costInHundredths > 0 && shares?.length === 2 && shares.some(isPayer) && shares.some(isReceiver)) return;
  throw new SplitwiseInputError('badShares', 'A payment needs one person who paid all of it and one who receives it: use paymentShares');
}

export function newExpenseBody(expense: NewExpense): UnknownRecord {
  if (!isRecord(expense)) throw new SplitwiseInputError('badShares', 'An expense is required');
  requireHundredths(expense.costInHundredths, 'costInHundredths');
  requireText(expense.description, 'description');
  requireGroupIdOrNone(expense.groupId);
  if (expense.isPayment && expense.shouldSplitEqually) requirePaymentShares(expense);
  if (expense.shouldSplitEqually) {
    if (expense.shares !== undefined) throw new SplitwiseInputError('badShares', 'Give shares or shouldSplitEqually, not both');
    requireId(expense.groupId, 'groupId (needed to split equally)');
    return { ...commonFields(expense), split_equally: true };
  }
  checkShares({ costInHundredths: expense.costInHundredths, shares: expense.shares });
  if (expense.isPayment) requirePaymentShares(expense);
  return { ...commonFields(expense), ...shareFields(expense.shares) };
}

export function expenseChangesBody(changes: ExpenseChanges): UnknownRecord {
  if (!isRecord(changes) || Object.values(changes).every((value) => value === undefined)) {
    throw new SplitwiseInputError('nothingToChange', 'Give at least one field to change');
  }
  const { shares, costInHundredths } = changes;
  if (shares === undefined) return commonFields(changes);
  if (costInHundredths === undefined) throw new SplitwiseInputError('badShares', 'costInHundredths is required when shares are given');
  checkShares({ costInHundredths, shares });
  return { ...commonFields(changes), ...shareFields(shares) };
}

/** One person owes another an amount: the second is treated as having paid all of it, the first as owing all of it. */
export type NewDebt = ExpenseDetails & {
  owedToUserId: number;
  owedByUserId: number;
  amountInHundredths: number;
  description: string;
  /** Left out or 0 for outside any group. */
  groupId?: number;
};

export type NewPayment = {
  fromUserId: number;
  toUserId: number;
  amountInHundredths: number;
  /** "Payment" when left out. */
  description?: string;
  /** Left out or 0 for outside any group. */
  groupId?: number;
  /** A code from currencies.list, such as USD. Give it every time: without it, Splitwise picks the currency. */
  currencyCode?: string;
  date?: string;
  details?: string;
};

type TwoPeople = { paidByUserId: number; paidByName: string; owedByUserId: number; owedByName: string; amountInHundredths: number };

function twoPersonShares({ paidByUserId, paidByName, owedByUserId, owedByName, amountInHundredths }: TwoPeople): ExpenseShare[] {
  requireId(paidByUserId, paidByName);
  requireId(owedByUserId, owedByName);
  if (paidByUserId === owedByUserId) throw new SplitwiseInputError('duplicatePerson', `${paidByName} and ${owedByName} must be different people`);
  if (requireHundredths(amountInHundredths, 'amountInHundredths') === 0) {
    throw new SplitwiseInputError('badAmount', 'amountInHundredths must be above 0');
  }
  return exactShares({ costInHundredths: amountInHundredths, paidByUserId, owed: [{ userId: owedByUserId, owedInHundredths: amountInHundredths }] });
}

export function debtExpense(debt: NewDebt): NewExpense {
  if (!isRecord(debt)) throw new SplitwiseInputError('badShares', 'A debt is required');
  const { owedToUserId, owedByUserId, amountInHundredths, groupId = 0, ...details } = debt;
  const shares = twoPersonShares({ paidByUserId: owedToUserId, paidByName: 'owedToUserId', owedByUserId, owedByName: 'owedByUserId', amountInHundredths });
  return { ...details, groupId, costInHundredths: amountInHundredths, shares };
}

/** The shares of a payment, for sendExpense with `isPayment: true`. */
export function paymentShares(payment: { fromUserId: number; toUserId: number; amountInHundredths: number }): ExpenseShare[] {
  if (!isRecord(payment)) throw new SplitwiseInputError('badShares', 'A payment is required');
  const { fromUserId, toUserId, amountInHundredths } = payment;
  // Whoever pays back is the one who "paid" the expense, and the receiver owes it, which cancels the earlier debt.
  return twoPersonShares({ paidByUserId: fromUserId, paidByName: 'fromUserId', owedByUserId: toUserId, owedByName: 'toUserId', amountInHundredths });
}

export function paymentExpense(payment: NewPayment): NewExpense {
  if (!isRecord(payment)) throw new SplitwiseInputError('badShares', 'A payment is required');
  const { amountInHundredths, description = 'Payment', groupId = 0, currencyCode, date, details } = payment;
  const shares = paymentShares(payment);
  return {
    description,
    isPayment: true,
    groupId,
    costInHundredths: amountInHundredths,
    shares,
    ...(currencyCode === undefined ? {} : { currencyCode }),
    ...(date === undefined ? {} : { date }),
    ...(details === undefined ? {} : { details }),
  };
}
