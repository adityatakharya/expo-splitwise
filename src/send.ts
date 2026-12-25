import type { SplitwiseClient } from './client.ts';
import { isSplitwiseError, SplitwiseInputError } from './errors.ts';
import { defaultSleep, waitUnlessCancelled } from './http.ts';
import { clientDetails } from './internal/client-details.ts';
import { newExpenseBody, type NewExpense } from './internal/expense-body.ts';
import { requireDate, requireId, requireTimeout } from './internal/input.ts';
import { isPositiveInteger } from './internal/values.ts';

/** The expense is looked for this far either side of its date, which covers a date stored in another time zone. */
const SEARCH_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Time given to a create that got no answer to appear in Splitwise, before the expense is created again. */
const LATE_CREATE_WAIT_MS = 5_000;
const REFERENCE_PATTERN = /^[A-Za-z0-9._:#-][A-Za-z0-9 ._:#-]{6,98}[A-Za-z0-9._:#-]$/;

/** A date and explicit shares are required: a later attempt needs the same date to find the expense, and the same shares to update it. */
export type SendableExpense = Extract<NewExpense, { shares: unknown }> & { date: string };

export type SendExpenseInput = {
  expense: SendableExpense;
  /** Your own id for this expense, unchanged between attempts and never used for another expense by anyone using your app: 8 to 100 characters of letters, digits, space . _ : # - */
  reference: string;
  /** The Splitwise id you saved after an earlier send. */
  savedExpenseId?: number | null | undefined;
  /** Add the expense again when the earlier one is deleted or not visible. */
  shouldAddAgain?: boolean;
  signal?: AbortSignal | undefined;
  /** The time limit for the create or update only, such as a longer one for a receipt. */
  timeoutMs?: number | undefined;
};

export type SendExpenseResult =
  | { status: 'created' | 'updated'; expenseId: number }
  | { status: 'deleted' }
  | { status: 'notVisible' };

type SendState = {
  sending: Set<string>;
  /** The dates each reference was sent with, and whether its last create got no clear answer and may still be on its way. */
  earlierSends: Map<string, { dates: Set<string>; isUncertain: boolean }>;
};

const sendStates = new WeakMap<object, SendState>();

function sendStateOf(client: SplitwiseClient): SendState {
  const group = clientDetails.get(client)?.sendGroup ?? client;
  const state = sendStates.get(group) ?? { sending: new Set(), earlierSends: new Map() };
  sendStates.set(group, state);
  return state;
}

function notesWithReference(details: string | undefined, reference: string): string {
  const notes = (details ?? '').trimEnd();
  if (!notes) return reference;
  const lines = notes.split(/\r?\n/);
  return lines[lines.length - 1] === reference ? notes : `${notes}\n${reference}`;
}

async function findByReference(client: SplitwiseClient, search: { groupId: number; dates: Iterable<string>; reference: string }, signal: AbortSignal | undefined) {
  let hasDeletedMatch = false;
  // The whole account is searched as well, because the group may have been changed in the app since the first attempt.
  const places = search.groupId ? [{ groupId: search.groupId }, {}] : [{}];
  for (const date of search.dates) {
    const dateMs = Date.parse(date);
    const period = {
      datedAfter: new Date(dateMs - SEARCH_WINDOW_MS).toISOString(),
      datedBefore: new Date(dateMs + SEARCH_WINDOW_MS).toISOString(),
    };
    for (const place of places) {
      for await (const found of client.expenses.listAll({ ...place, ...period }, { signal })) {
        // A whole line, so that the reference order-1 is never found inside order-12.
        if (typeof found.details !== 'string' || !found.details.split(/\r?\n/).includes(search.reference)) continue;
        if (!found.deletedAt) return { liveId: found.id, hasDeletedMatch };
        // The search goes on, because the expense may have been added again after this one was deleted.
        hasDeletedMatch = true;
      }
    }
  }
  return { liveId: null, hasDeletedMatch };
}

/** Whether an expense saved earlier can still be updated. */
async function stateOfSaved(client: SplitwiseClient, expenseId: number, signal: AbortSignal | undefined) {
  try {
    const saved = await client.expenses.get(expenseId, { signal });
    return saved.deletedAt ? 'deleted' : 'live';
  } catch (error) {
    // Splitwise gives these answers both for a deleted expense and for one this user can no longer see.
    if (isSplitwiseError(error, 'notFound', 'forbidden')) return 'notVisible';
    throw error;
  }
}

async function createOrUpdate(client: SplitwiseClient, input: SendExpenseInput, expense: SendableExpense): Promise<SendExpenseResult> {
  const { reference, savedExpenseId, shouldAddAgain, signal, timeoutMs } = input;
  const writeOptions = { signal, timeoutMs };
  if (isPositiveInteger(savedExpenseId)) {
    const state = await stateOfSaved(client, savedExpenseId, signal);
    if (state === 'live') {
      await client.expenses.update(savedExpenseId, expense, writeOptions);
      return { status: 'updated', expenseId: savedExpenseId };
    }
    if (!shouldAddAgain) return { status: state };
  }
  // An earlier attempt may have reached Splitwise without its answer arriving.
  const { earlierSends } = sendStateOf(client);
  const earlier = earlierSends.get(reference);
  const search = { groupId: expense.groupId ?? 0, dates: new Set([expense.date, ...(earlier?.dates ?? [])]), reference };
  let found = await findByReference(client, search, signal);
  if (found.liveId === null && earlier?.isUncertain) {
    await waitUnlessCancelled(clientDetails.get(client)?.sleep ?? defaultSleep, LATE_CREATE_WAIT_MS, signal);
    found = await findByReference(client, search, signal);
  }
  if (found.liveId !== null) {
    await client.expenses.update(found.liveId, expense, writeOptions);
    earlierSends.set(reference, { dates: search.dates, isUncertain: false });
    return { status: 'updated', expenseId: found.liveId };
  }
  // The user deleted what an earlier attempt added, so adding it again is for them to decide.
  if (found.hasDeletedMatch && !shouldAddAgain) return { status: 'deleted' };
  try {
    const created = await client.expenses.create(expense, writeOptions);
    earlierSends.set(reference, { dates: search.dates, isUncertain: false });
    return { status: 'created', expenseId: created.id };
  } catch (error) {
    if (isSplitwiseError(error) && error.mayHaveBeenApplied) earlierSends.set(reference, { dates: search.dates, isUncertain: true });
    throw error;
  }
}

/**
 * Creates the expense, or updates the one an earlier attempt made. The reference becomes the last line of the notes.
 * When the attempt just before got no answer, it waits a few seconds and looks again before creating.
 * An expense that was deleted in Splitwise is added again only with `shouldAddAgain`.
 *
 * Limits, because Splitwise has no way to say "add this only once": a create that Splitwise finishes after that second
 * look is added twice; earlier attempts are remembered per client, until the app restarts; two phones sending at the same moment need a lock in your own app; until the id is saved, an
 * expense whose date moved by more than a day (in Splitwise, or in your app after a restart) is not found; an update
 * replaces the notes, and changes any expense that carries the reference, whoever added it.
 */
export async function sendExpense(client: SplitwiseClient, input: SendExpenseInput): Promise<SendExpenseResult> {
  const { reference } = input;
  if (typeof reference !== 'string' || !REFERENCE_PATTERN.test(reference)) {
    throw new SplitwiseInputError('badReference', 'reference must be 8 to 100 letters, digits, spaces or . _ : # - with no space at either end');
  }
  const { savedExpenseId } = input;
  if (savedExpenseId !== undefined && savedExpenseId !== null) requireId(savedExpenseId, 'savedExpenseId');
  requireDate(input.expense.date, 'date');
  if (input.timeoutMs !== undefined) requireTimeout(input.timeoutMs, 'timeoutMs');
  const expense = { ...input.expense, details: notesWithReference(input.expense.details, reference) };
  newExpenseBody(expense); // refuses a bad expense before the first request
  if (!expense.shares) throw new SplitwiseInputError('badShares', 'sendExpense needs explicit shares');

  const { sending } = sendStateOf(client);
  if (sending.has(reference)) throw new SplitwiseInputError('alreadySending', 'This reference is already being sent');
  sending.add(reference);
  try {
    return await createOrUpdate(client, input, expense);
  } finally {
    sending.delete(reference);
  }
}
