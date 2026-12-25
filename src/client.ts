import { SplitwiseError, SplitwiseInputError } from './errors.ts';
import {
  callSplitwise,
  DEFAULT_READ_RETRIES,
  defaultSleep,
  MOST_READ_RETRIES,
  type CallEvent,
  type HttpSettings,
  type Sleep,
  type SplitwiseRequest,
} from './http.ts';
import { toCamelCase } from './internal/camel-case.ts';
import { clientDetails } from './internal/client-details.ts';
import { DEFAULT_TIMEOUT_MS } from './internal/constants.ts';
import {
  debtExpense,
  expenseChangesBody,
  newExpenseBody,
  paymentExpense,
  type ExpenseChanges,
  type NewDebt,
  type NewExpense,
  type NewPayment,
  type Receipt,
} from './internal/expense-body.ts';
import { requireAnyRequest, requireCount, requireDate, requireGroupIdOrNone, requireId, requireText, requireTimeout, type AnyRequest } from './internal/input.ts';
import { flattenUsers, personFields, type NamedPersonInput, type PersonInput } from './internal/people.ts';
import { secretsOfRequest } from './internal/redact.ts';
import * as replies from './internal/replies.ts';
import { globalFetch, type FetchLike } from './internal/timed-fetch.ts';
import type {
  Comment,
  Currency,
  CurrentUser,
  Expense,
  Friend,
  Group,
  GroupType,
  GroupWithMembers,
  Notification,
  ParentCategory,
  User,
} from './types.ts';

export type { AnyRequest, CallEvent, ExpenseChanges, NewDebt, NewExpense, NewPayment, NamedPersonInput, PersonInput, Receipt };

/** How many expenses listAll asks for at a time. Splitwise may give fewer. */
const EXPENSE_PAGE_SIZE = 100;

export type SplitwiseClientOptions = {
  /** The user's token, or a function that reads it each time. */
  accessToken: string | (() => string | null | Promise<string | null>);
  /** How long one request may take, headers and body together. */
  timeoutMs?: number;
  fetch?: FetchLike;
  /** Called when Splitwise no longer accepts the token, with that token. */
  onAccessEnded?: (refusedToken: string) => void | Promise<void>;
  /** How many more times a failed read is tried, 0 to 5; 2 when left out. 0 also turns off the retry when limited. Writes are always sent once. */
  maxReadRetries?: number;
  /** Called once for each HTTP attempt when it ends. It is not waited for, and its failure changes nothing. */
  onCall?: (event: CallEvent) => unknown;
  /** For tests. */
  sleep?: Sleep;
  /** For tests. */
  random?: () => number;
};

export type CallOptions = {
  signal?: AbortSignal | undefined;
  /** The time limit for this call, in place of the client's. A receipt upload may need longer. */
  timeoutMs?: number | undefined;
};

export type UserChanges = {
  firstName?: string;
  lastName?: string;
  email?: string;
  password?: string;
  locale?: string;
  defaultCurrency?: string;
};

export type NewGroup = { name: string; groupType?: GroupType; simplifyByDefault?: boolean; users?: PersonInput[] };

export type NewFriend = { email: string; firstName?: string; lastName?: string };

export type ExpenseFilters = {
  /** When given, Splitwise ignores friendId. */
  groupId?: number;
  friendId?: number;
  datedAfter?: string;
  datedBefore?: string;
  updatedAfter?: string;
  updatedBefore?: string;
  /** Splitwise gives 20 when left out. */
  limit?: number;
  offset?: number;
};

export type NotificationFilters = { updatedAfter?: string; limit?: number };

type Request<Result> = Omit<SplitwiseRequest<Result>, 'accessToken' | 'signal'>;

/** A token with a space or line break would make the request library repeat it in its own error. */
function requireUsableToken(token: string): string {
  if (/[\s\u0000-\u001f\u007f]/.test(token)) throw new SplitwiseInputError('badAccessToken', 'The access token contains a space or line break');
  return token;
}

function expenseQuery(filters: ExpenseFilters): Record<string, string | number | undefined> {
  const { groupId, friendId, datedAfter, datedBefore, updatedAfter, updatedBefore, limit, offset } = filters;
  const optionalDate = (value: string | undefined, name: string) => (value === undefined ? undefined : requireDate(value, name));
  return {
    group_id: groupId === undefined ? undefined : requireGroupIdOrNone(groupId),
    friend_id: friendId === undefined ? undefined : requireId(friendId, 'friendId'),
    dated_after: optionalDate(datedAfter, 'datedAfter'),
    dated_before: optionalDate(datedBefore, 'datedBefore'),
    updated_after: optionalDate(updatedAfter, 'updatedAfter'),
    updated_before: optionalDate(updatedBefore, 'updatedBefore'),
    limit: limit === undefined ? undefined : requireCount(limit, 'limit', 1),
    offset: offset === undefined ? undefined : requireCount(offset, 'offset', 0),
  };
}

function requireReadRetries(value: unknown): number {
  const retries = requireCount(value, 'maxReadRetries', 0);
  if (retries > MOST_READ_RETRIES) throw new SplitwiseInputError('badNumber', `maxReadRetries must be at most ${MOST_READ_RETRIES}`);
  return retries;
}

export function createSplitwiseClient(options: SplitwiseClientOptions) {
  const settings: HttpSettings = {
    fetch: options.fetch ?? globalFetch,
    sleep: options.sleep ?? defaultSleep,
    random: options.random ?? Math.random,
    timeoutMs: requireTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 'timeoutMs'),
    maxReadRetries: requireReadRetries(options.maxReadRetries ?? DEFAULT_READ_RETRIES),
    onCall: options.onCall,
  };

  const settingsFor = ({ timeoutMs }: CallOptions): HttpSettings =>
    timeoutMs === undefined ? settings : { ...settings, timeoutMs: requireTimeout(timeoutMs, 'timeoutMs') };

  async function readToken(): Promise<string | null> {
    const { accessToken } = options;
    const token = typeof accessToken === 'function' ? await accessToken() : accessToken;
    return token?.trim() ? requireUsableToken(token) : null;
  }

  /** For the calls Splitwise answers without a login. */
  function callWithoutLogin<Result>(request: Request<Result>, callOptions: CallOptions): Promise<Result> {
    return callSplitwise(settingsFor(callOptions), { ...request, accessToken: null, signal: callOptions.signal });
  }

  async function call<Result>(request: Request<Result>, callOptions: CallOptions): Promise<Result> {
    const callSettings = settingsFor(callOptions);
    const accessToken = await readToken();
    if (!accessToken) throw new SplitwiseError('notLinked', 'There is no Splitwise access token');
    try {
      return await callSplitwise(callSettings, { ...request, accessToken, signal: callOptions.signal });
    } catch (error) {
      if (error instanceof SplitwiseError && error.kind === 'accessEnded') {
        try {
          await options.onAccessEnded?.(accessToken);
        } catch {
          // The app's own cleanup failing must not replace the reason the call failed.
        }
      }
      throw error;
    }
  }

  const get = <Result>(path: string, readReply: Request<Result>['readReply'], callOptions: CallOptions, query?: Request<Result>['query']) =>
    call({ method: 'GET', path, query, readReply }, callOptions);

  const post = <Result>(path: string, body: Record<string, unknown> | undefined, readReply: Request<Result>['readReply'], callOptions: CallOptions) =>
    call({ method: 'POST', path, body, readReply }, callOptions);

  const users = {
    getCurrent: async (callOptions: CallOptions = {}) => get('get_current_user', replies.readOne<CurrentUser>('user'), callOptions),
    get: async (userId: number, callOptions: CallOptions = {}) => get(`get_user/${requireId(userId, 'userId')}`, replies.readOne<User>('user'), callOptions),
    update: async (userId: number, changes: UserChanges, callOptions: CallOptions = {}) => {
      const { firstName, lastName, email, password, locale, defaultCurrency } = changes;
      const body = { first_name: firstName, last_name: lastName, email, password, locale, default_currency: defaultCurrency };
      if (Object.values(body).every((value) => value === undefined)) {
        throw new SplitwiseInputError('nothingToChange', 'Give at least one field to change');
      }
      return call(
        {
          method: 'POST',
          path: `update_user/${requireId(userId, 'userId')}`,
          body,
          secrets: password ? [password] : [],
          readReply: replies.readUpdatedUser<User>,
        },
        callOptions,
      );
    },
  };

  const groups = {
    /** Real groups only: Splitwise's group 0, which holds expenses outside any group, is left out. */
    list: async (callOptions: CallOptions = {}) => get('get_groups', replies.readGroups<Group>, callOptions),
    get: async (groupId: number, callOptions: CallOptions = {}) =>
      get(`get_group/${requireId(groupId, 'groupId')}`, replies.readGroupWithMembers<GroupWithMembers>(groupId), callOptions),
    create: async (group: NewGroup, callOptions: CallOptions = {}) =>
      post(
        'create_group',
        {
          name: requireText(group.name, 'name'),
          group_type: group.groupType,
          simplify_by_default: group.simplifyByDefault,
          ...flattenUsers((group.users ?? []).map((person) => personFields(person, { isNameRequired: false }))),
        },
        replies.readOne<Group>('group'),
        callOptions,
      ),
    /** Also destroys the group's expenses. */
    delete: async (groupId: number, callOptions: CallOptions = {}) =>
      post(`delete_group/${requireId(groupId, 'groupId')}`, undefined, replies.readSuccess, callOptions),
    restore: async (groupId: number, callOptions: CallOptions = {}) =>
      post(`undelete_group/${requireId(groupId, 'groupId')}`, undefined, replies.readSuccess, callOptions),
    /** Gives the person as added, with their Splitwise id, or null when Splitwise names nobody. */
    addUser: async (groupId: number, person: NamedPersonInput, callOptions: CallOptions = {}) =>
      post(
        'add_user_to_group',
        { group_id: requireId(groupId, 'groupId'), ...personFields(person, { isNameRequired: true }) },
        replies.readAddedUser<User>,
        callOptions,
      ),
    /** Splitwise refuses while the person still has a balance in the group. */
    removeUser: async (groupId: number, userId: number, callOptions: CallOptions = {}) =>
      post(
        'remove_user_from_group',
        { group_id: requireId(groupId, 'groupId'), user_id: requireId(userId, 'userId') },
        replies.readSuccess,
        callOptions,
      ),
  };

  const friends = {
    list: async (callOptions: CallOptions = {}) => get('get_friends', replies.readList<Friend>('friends'), callOptions),
    get: async (userId: number, callOptions: CallOptions = {}) =>
      get(`get_friend/${requireId(userId, 'userId')}`, replies.readOne<Friend>('friend'), callOptions),
    create: async (friend: NewFriend, callOptions: CallOptions = {}) =>
      post(
        'create_friend',
        { user_email: requireText(friend.email, 'email'), user_first_name: friend.firstName, user_last_name: friend.lastName },
        replies.readOne<Friend>('friend'),
        callOptions,
      ),
    /** Can partly work: `added` holds who was added and `reasons` why others were not. */
    createMany: async (newFriends: NewFriend[], callOptions: CallOptions = {}) => {
      if (!newFriends.length) throw new SplitwiseInputError('badPerson', 'Give at least one friend to add');
      const people = newFriends.map((friend) => {
        requireText(friend.email, 'email');
        return personFields(friend, { isNameRequired: false });
      });
      return call(
        {
          method: 'POST',
          path: 'create_friends',
          body: flattenUsers(people),
          isPartlyDone: replies.hasAddedUsers,
          readReply: replies.readAddedFriends<Friend>,
        },
        callOptions,
      );
    },
    delete: async (userId: number, callOptions: CallOptions = {}) =>
      post(`delete_friend/${requireId(userId, 'userId')}`, undefined, replies.readSuccess, callOptions),
  };

  const createExpense = async (expense: NewExpense, callOptions: CallOptions) =>
    call(
      { method: 'POST', path: 'create_expense', body: newExpenseBody(expense), receipt: expense.receipt, readReply: replies.readFirst<Expense>('expenses') },
      callOptions,
    );

  const expenses = {
    /** One page, which can include deleted expenses: check `deletedAt`. */
    list: async (filters: ExpenseFilters = {}, callOptions: CallOptions = {}) =>
      get('get_expenses', replies.readList<Expense>('expenses'), callOptions, expenseQuery(filters)),
    /** Every expense that fits the filters, fetched page by page. `limit` sets the page size. */
    async *listAll(filters: ExpenseFilters = {}, callOptions: CallOptions = {}): AsyncGenerator<Expense, void, void> {
      const seenIds = new Set<number>();
      let offset = filters.offset ?? 0;
      for (;;) {
        const page = await expenses.list({ ...filters, limit: filters.limit ?? EXPENSE_PAGE_SIZE, offset }, callOptions);
        // Only an empty page ends the list: Splitwise may give fewer than asked before the end.
        if (!page.length) return;
        let newCount = 0;
        for (const expense of page) {
          if (seenIds.has(expense.id)) continue;
          seenIds.add(expense.id);
          newCount += 1;
          yield expense;
        }
        if (!newCount) throw new SplitwiseError('unexpectedReply', 'Splitwise repeated a page of expenses');
        offset += page.length;
      }
    },
    get: async (expenseId: number, callOptions: CallOptions = {}) =>
      get(`get_expense/${requireId(expenseId, 'expenseId')}`, replies.readOne<Expense>('expense'), callOptions),
    create: async (expense: NewExpense, callOptions: CallOptions = {}) => createExpense(expense, callOptions),
    /**
     * Records that one person has paid another. It moves no money. Splitwise does not document creating a payment:
     * `payment` on the returned expense shows whether it was taken as one.
     */
    recordPayment: async (payment: NewPayment, callOptions: CallOptions = {}) => createExpense(paymentExpense(payment), callOptions),
    /** An ordinary expense that one person paid and the other owes in full. */
    createDebt: async (debt: NewDebt, callOptions: CallOptions = {}) => createExpense(debtExpense(debt), callOptions),
    /** Only the fields given change. Shares, when given, replace all earlier shares and need the cost. */
    update: async (expenseId: number, changes: ExpenseChanges, callOptions: CallOptions = {}) =>
      call(
        {
          method: 'POST',
          path: `update_expense/${requireId(expenseId, 'expenseId')}`,
          body: expenseChangesBody(changes),
          receipt: changes.receipt,
          readReply: replies.readFirst<Expense>('expenses'),
        },
        callOptions,
      ),
    delete: async (expenseId: number, callOptions: CallOptions = {}) =>
      post(`delete_expense/${requireId(expenseId, 'expenseId')}`, undefined, replies.readSuccess, callOptions),
    restore: async (expenseId: number, callOptions: CallOptions = {}) =>
      post(`undelete_expense/${requireId(expenseId, 'expenseId')}`, undefined, replies.readSuccess, callOptions),
  };

  const comments = {
    list: async (expenseId: number, callOptions: CallOptions = {}) =>
      get('get_comments', replies.readList<Comment>('comments'), callOptions, { expense_id: requireId(expenseId, 'expenseId') }),
    create: async (expenseId: number, content: string, callOptions: CallOptions = {}) =>
      post(
        'create_comment',
        { expense_id: requireId(expenseId, 'expenseId'), content: requireText(content, 'content') },
        replies.readOne<Comment>('comment'),
        callOptions,
      ),
    delete: async (commentId: number, callOptions: CallOptions = {}) =>
      post(`delete_comment/${requireId(commentId, 'commentId')}`, undefined, replies.readOne<Comment>('comment'), callOptions),
  };

  const notifications = {
    /** Most recent first. A limit of 0, or none, asks for as many as Splitwise allows. */
    list: async (filters: NotificationFilters = {}, callOptions: CallOptions = {}) =>
      get('get_notifications', replies.readList<Notification>('notifications'), callOptions, {
        updated_after: filters.updatedAfter === undefined ? undefined : requireDate(filters.updatedAfter, 'updatedAfter'),
        limit: filters.limit === undefined ? undefined : requireCount(filters.limit, 'limit', 0),
      }),
  };

  const currencies = {
    /** Needs no login. */
    list: async (callOptions: CallOptions = {}) =>
      callWithoutLogin({ method: 'GET', path: 'get_currencies', readReply: replies.readCurrencies<Currency> }, callOptions),
  };

  const categories = {
    /** Needs no login. Use a subcategory's id on an expense, not a parent's. */
    list: async (callOptions: CallOptions = {}) =>
      callWithoutLogin({ method: 'GET', path: 'get_categories', readReply: replies.readList<ParentCategory>('categories') }, callOptions),
  };

  /**
   * Any call this package has no method for. The reply comes back in camelCase, unchecked beyond Splitwise's own
   * refusal. Only a GET is retried, so use POST for anything that changes data.
   */
  const request = async (anyRequest: AnyRequest, callOptions: CallOptions = {}): Promise<unknown> => {
    const { method, path, query, body, shouldAllowErrors } = requireAnyRequest(anyRequest);
    const isPartlyDone = shouldAllowErrors ? () => true : undefined;
    return call({ method, path, query, body, isPartlyDone, secrets: secretsOfRequest(query, body), readReply: toCamelCase }, callOptions);
  };

  const client = { users, groups, friends, expenses, comments, notifications, currencies, categories, request };
  clientDetails.set(client, { sleep: settings.sleep, sendGroup: client });
  return client;
}

export type SplitwiseClient = ReturnType<typeof createSplitwiseClient>;
