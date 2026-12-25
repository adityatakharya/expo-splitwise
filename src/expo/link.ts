// The phone's side of sign-in, written against a small `platform` object so that it can be tested without a device.
import { createSplitwiseClient, type SplitwiseClient, type SplitwiseClientOptions } from '../client.ts';
import { defaultSleep, type Sleep } from '../http.ts';
import { isSplitwiseError, SplitwiseInputError } from '../errors.ts';
import { DEFAULT_TIMEOUT_MS, SPLITWISE_AUTHORIZE_URL } from '../internal/constants.ts';
import { base64ToBase64Url, bytesToBase64Url, readQueryValues } from '../internal/encoding.ts';
import { clientDetails } from '../internal/client-details.ts';
import { requireTimeout } from '../internal/input.ts';
import { redactedError } from '../internal/redact.ts';
import { globalFetch, type FetchLike } from '../internal/timed-fetch.ts';
import { hasText, isPositiveInteger, joinName, parseJsonRecord, type UnknownRecord } from '../internal/values.ts';
import { isSplitwiseLinkError, LINK_KIND_OF_API_ERROR, SplitwiseLinkError, TEMPORARY_LINK_KINDS } from './errors.ts';
import { callSignInServer } from './server-call.ts';

const VERIFIER_BYTE_COUNT = 32;
/** Longer than the server's own limit for Splitwise, so the server's answer arrives before the phone gives up. */
const DEFAULT_SERVER_TIMEOUT_MS = 2 * DEFAULT_TIMEOUT_MS;

export type LinkPlatform = {
  randomBytes: (count: number) => Uint8Array;
  sha256Base64: (text: string) => Promise<string>;
  secureStorage: {
    get: (key: string) => Promise<string | null>;
    set: (key: string, value: string) => Promise<void>;
    delete: (key: string) => Promise<void>;
  };
  openAuthSession: (url: string, returnUrl: string) => Promise<{ type: string; url?: string }>;
  fetch?: FetchLike;
  /** For tests. */
  sleep?: Sleep;
};

export type SplitwiseConnection = { accessToken: string; userId: number; name: string };

export type LinkResult =
  | { status: 'linked'; connection: SplitwiseConnection }
  | { status: 'cancelled' }
  | { status: 'closed' }
  | { status: 'failed' };

export type SplitwiseLinkOptions = {
  /** Your app's id for the signed-in user. Each account keeps its own Splitwise connection. */
  accountId: string;
  /** The address of the server's handleAction. */
  serverUrl: string;
  /** Your login headers, read for each call. */
  getHeaders: () => Record<string, string> | Promise<Record<string, string>>;
  /** The link that brings the browser back into your app. */
  returnUrl: string;
  /** How long one call to Splitwise may take. */
  timeoutMs?: number;
  /** How long one call to your server may take. Keep it longer than the server's own limit for Splitwise. */
  serverTimeoutMs?: number;
  /** Used for calls to Splitwise and to your server, in place of the app's own fetch. */
  fetch?: FetchLike;
  /** As in createSplitwiseClient. */
  onCall?: SplitwiseClientOptions['onCall'];
  /** As in createSplitwiseClient. */
  maxReadRetries?: SplitwiseClientOptions['maxReadRetries'];
};

/** `isRepeated`: the link had been used before, so nothing was exchanged. */
type ExchangeResult = { result: LinkResult; isRepeated: boolean };

/** What every link object for one account shares, so two of them never exchange the same approval twice. */
type AccountState = {
  linking: Promise<LinkResult> | null;
  exchanges: Map<string, Promise<ExchangeResult>>;
  /** Every exchange started since the browser last opened. */
  recentExchanges: Promise<ExchangeResult>[];
  exchangeCount: number;
  /** The number of the newest exchange that was saved, so a slow older one cannot replace it. */
  savedExchange: number;
  /** Links already dealt with: the system can deliver the link that opened the app again and again. */
  usedFinishTokens: Set<string>;
  storageQueue: Promise<unknown>;
  /** Raised by unlink, so a sign-in that was under way does not link again. */
  unlinkCount: number;
};

const accountStates = new WeakMap<LinkPlatform, Map<string, AccountState>>();

function accountStateOf(platform: LinkPlatform, key: string): AccountState {
  const states = accountStates.get(platform) ?? new Map<string, AccountState>();
  accountStates.set(platform, states);
  const state = states.get(key) ?? { linking: null, exchangeCount: 0, savedExchange: 0, exchanges: new Map(), recentExchanges: [], usedFinishTokens: new Set(), storageQueue: Promise.resolve(), unlinkCount: 0 };
  states.set(key, state);
  return state;
}

/** Secure storage accepts few characters in a key; every other one becomes _code_, so no two accounts share a key. */
function encodeForKey(accountId: string): string {
  return accountId.replace(/[^A-Za-z0-9-]/gu, (character) => `_${character.codePointAt(0)?.toString(16)}_`);
}

function readConnection(saved: string | null): SplitwiseConnection | null {
  const data = saved ? parseJsonRecord(saved) : null;
  if (!data) return null;
  const { accessToken, userId, name } = data;
  if (!hasText(accessToken) || !isPositiveInteger(userId) || typeof name !== 'string') return null;
  return { accessToken, userId, name };
}

/** A sign-in under way. The token is kept from the moment it arrives, because the server gives it only once. */
type ReceivedToken = { finishToken: string; accessToken: string };
type PendingSignIn = { codeVerifier: string; received?: ReceivedToken };

function readPendingSignIn(saved: string | null): PendingSignIn | null {
  const data = saved ? parseJsonRecord(saved) : null;
  if (!data || !hasText(data['codeVerifier'])) return null;
  const { codeVerifier, finishToken, accessToken } = data;
  return hasText(finishToken) && hasText(accessToken) ? { codeVerifier, received: { finishToken, accessToken } } : { codeVerifier };
}

function isSplitwiseAuthorizeUrl(url: unknown): url is string {
  return typeof url === 'string' && url.startsWith(`${SPLITWISE_AUTHORIZE_URL}?`) && !/[\s#\\]/.test(url);
}

/** A link without its query, compared loosely because systems may change its case, encode letters or add a slash. */
function linkAddressOf(url: string): string {
  const address = (url.split(/[?#]/)[0] ?? '').replace(/\/+$/, '');
  try {
    return decodeURI(address).toLowerCase();
  } catch {
    return address.toLowerCase();
  }
}

/** The phone's storage, with its failures turned into a kind the app can act on. */
function withStorageErrors(storage: LinkPlatform['secureStorage']): LinkPlatform['secureStorage'] {
  const guard = async <Result>(action: () => Promise<Result>): Promise<Result> => {
    try {
      return await action();
    } catch (error) {
      throw new SplitwiseLinkError('storageFailed', "The phone's secure storage failed", { cause: redactedError(error, []) });
    }
  };
  return {
    get: (key) => guard(() => storage.get(key)),
    set: (key, value) => guard(() => storage.set(key, value)),
    delete: (key) => guard(() => storage.delete(key)),
  };
}

export function createSplitwiseLinkWith(platform: LinkPlatform, options: SplitwiseLinkOptions) {
  const { accountId, serverUrl, getHeaders, returnUrl, timeoutMs } = options;
  const serverTimeoutMs = requireTimeout(options.serverTimeoutMs ?? DEFAULT_SERVER_TIMEOUT_MS, 'serverTimeoutMs');
  if (timeoutMs !== undefined) requireTimeout(timeoutMs, 'timeoutMs');
  const blank = Object.entries({ accountId, serverUrl, returnUrl }).find(([, value]) => !hasText(value));
  if (blank) throw new SplitwiseInputError('badSetting', `${blank[0]} must not be blank`);

  const accountKey = encodeForKey(accountId);
  const connectionKey = `expo-splitwise.connection.v1.${accountKey}`;
  const signInKey = `expo-splitwise.sign-in.v1.${accountKey}`;
  const lastFinishKey = `expo-splitwise.last-finish.v1.${accountKey}`;
  const account = accountStateOf(platform, accountKey);
  const fetchToUse = options.fetch ?? platform.fetch ?? globalFetch;
  const secureStorage = withStorageErrors(platform.secureStorage);

  /** Storage changes run one at a time, so a check and the change that follows it cannot be split. */
  function inStorageOrder<Result>(change: () => Promise<Result>): Promise<Result> {
    const result = account.storageQueue.then(change);
    account.storageQueue = result.catch(() => {});
    return result;
  }

  const read = async () => readConnection(await secureStorage.get(connectionKey));

  /** A client with this link's own fetch and time limit. */
  function clientWith(settings: Pick<SplitwiseClientOptions, 'accessToken' | 'onAccessEnded'>): SplitwiseClient {
    return createSplitwiseClient({
      ...settings,
      fetch: fetchToUse,
      ...(platform.sleep ? { sleep: platform.sleep } : {}),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(options.onCall ? { onCall: options.onCall } : {}),
      ...(options.maxReadRetries === undefined ? {} : { maxReadRetries: options.maxReadRetries }),
    });
  }

  async function callServer(body: UnknownRecord) {
    return callSignInServer({
      fetch: fetchToUse,
      serverUrl,
      headers: await getHeaders(),
      body,
      timeoutMs: serverTimeoutMs,
    });
  }

  async function readSplitwiseUser(accessToken: string) {
    try {
      return await clientWith({ accessToken }).users.getCurrent();
    } catch (error) {
      const kind = (isSplitwiseError(error) && LINK_KIND_OF_API_ERROR[error.kind]) || 'unexpectedReply';
      const retryAfterMs = isSplitwiseError(error) ? error.retryAfterMs : undefined;
      throw new SplitwiseLinkError(kind, 'Reading the Splitwise user failed', { cause: error, retryAfterMs });
    }
  }

  const readPending = async () => readPendingSignIn(await secureStorage.get(signInKey));

  /** Only prevents repeated work, so when it cannot be read, the link is treated as new. */
  async function isUsed(finishToken: string): Promise<boolean> {
    return account.usedFinishTokens.has(finishToken) || (await secureStorage.get(lastFinishKey).catch(() => null)) === finishToken;
  }

  /** Changes the waiting sign-in only while it is still this one: the user may have started a newer one. */
  async function changePending(codeVerifier: string, change: () => Promise<void>): Promise<void> {
    if ((await readPending())?.codeVerifier === codeVerifier) await change();
  }

  const dropPending = (codeVerifier: string) => changePending(codeVerifier, () => secureStorage.delete(signInKey)).catch(() => {});

  type Exchange = { number: number; unlinkCountAtStart: number; codeVerifier: string };

  /** Reads whose token it is, then saves the connection, unless the user unlinked or linked anew in the meantime. */
  async function saveConnection({ accessToken, finishToken }: ReceivedToken, current: Exchange): Promise<LinkResult> {
    const user = await readSplitwiseUser(accessToken);
    const connection = { accessToken, userId: user.id, name: joinName(user.firstName, user.lastName) };
    return inStorageOrder<LinkResult>(async () => {
      if (account.unlinkCount !== current.unlinkCountAtStart) return { status: 'closed' };
      if (account.savedExchange > current.number) {
        const newer = await read();
        return newer ? { status: 'linked', connection: newer } : { status: 'closed' };
      }
      await secureStorage.set(connectionKey, JSON.stringify(connection));
      account.savedExchange = current.number;
      // The link is made; these two only tidy up, so their failure must not report it as failed.
      await secureStorage.set(lastFinishKey, finishToken).catch(() => {});
      await dropPending(current.codeVerifier);
      return { status: 'linked', connection };
    });
  }

  /** Saves the connection. After a failure that will not pass, the waiting token is dropped so that a new approval can start. */
  async function complete(received: ReceivedToken, current: Exchange): Promise<LinkResult> {
    try {
      return await saveConnection(received, current);
    } catch (error) {
      if (!isSplitwiseLinkError(error, ...TEMPORARY_LINK_KINDS)) await inStorageOrder(() => dropPending(current.codeVerifier));
      throw error;
    }
  }

  async function currentLink(): Promise<LinkResult> {
    const connection = await read();
    return connection ? { status: 'linked', connection } : { status: 'closed' };
  }

  async function exchange(finishToken: string, number: number): Promise<ExchangeResult> {
    const unlinkCountAtStart = account.unlinkCount;
    if (await isUsed(finishToken)) return { result: await currentLink(), isRepeated: true };
    const pending = await readPending();
    if (!pending) {
      // An older link delivered again, after a later sign-in was completed.
      const result = await currentLink();
      if (result.status === 'linked') return { result, isRepeated: true };
      throw new SplitwiseLinkError('expired', 'There is no sign-in waiting for this link');
    }
    const { codeVerifier, received } = pending;
    const current: Exchange = { number, unlinkCountAtStart, codeVerifier };
    if (received?.finishToken === finishToken) return { result: await complete(received, current), isRepeated: false };
    const { accessToken } = await callServer({ action: 'finish', finishToken, codeVerifier });
    if (!hasText(accessToken)) throw new SplitwiseLinkError('unexpectedReply', 'The sign-in server sent no token');
    const isStillWanted = await inStorageOrder(async () => {
      if (account.unlinkCount !== unlinkCountAtStart) return false;
      // Kept in case the next step fails. When even this fails, the next step can still work.
      const waiting = JSON.stringify({ codeVerifier, finishToken, accessToken });
      await changePending(codeVerifier, () => secureStorage.set(signInKey, waiting)).catch(() => {});
      return true;
    });
    const result: LinkResult = isStillWanted ? await complete({ finishToken, accessToken }, current) : { status: 'closed' };
    return { result, isRepeated: false };
  }

  /** Completes an approval whose last step failed earlier, without asking the user to approve again. */
  async function resumeReceivedSignIn(): Promise<LinkResult | null> {
    // Unreadable storage counts as nothing waiting, so that the user can still link afresh.
    const pending = await readPending().catch(() => null);
    if (!pending?.received) return null;
    const { codeVerifier, received } = pending;
    if (await isUsed(received.finishToken)) {
      // Left over from a sign-in that was completed but could not tidy up.
      await inStorageOrder(() => dropPending(codeVerifier));
      return null;
    }
    try {
      return (await exchangeOnce(received.finishToken)).result;
    } catch (error) {
      if (isSplitwiseLinkError(error, ...TEMPORARY_LINK_KINDS)) throw error;
      return null; // that approval cannot be completed, so a new one is asked for
    }
  }

  /** The browser and the app's own link route can both deliver one link; the exchange runs once for both. */
  function exchangeOnce(finishToken: string): Promise<ExchangeResult> {
    const running = account.exchanges.get(finishToken);
    if (running) return running;
    account.exchangeCount += 1;
    const started = exchange(finishToken, account.exchangeCount);
    account.exchanges.set(finishToken, started);
    account.recentExchanges.push(started);
    started.then(
      () => {
        account.usedFinishTokens.add(finishToken);
        account.exchanges.delete(finishToken);
      },
      () => account.exchanges.delete(finishToken), // a failed exchange can be tried again
    );
    return started;
  }

  /** Completes a sign-in from the link that opened your app. Null when the link is not from Splitwise sign-in. */
  async function finishFromUrl(url: string): Promise<LinkResult | null> {
    if (linkAddressOf(url) !== linkAddressOf(returnUrl)) return null;
    const values = readQueryValues(url);
    const status = values.get('splitwise');
    if (status === undefined) return null;
    if (status === 'cancelled') return { status: 'cancelled' };
    const finishToken = values.get('finish');
    return status === 'approved' && finishToken ? (await exchangeOnce(finishToken)).result : { status: 'failed' };
  }

  async function signIn(): Promise<LinkResult> {
    const unlinkCountAtStart = account.unlinkCount;
    const isUnlinkedSince = () => account.unlinkCount !== unlinkCountAtStart;
    const resumed = await resumeReceivedSignIn();
    if (resumed) return resumed;
    const codeVerifier = bytesToBase64Url(platform.randomBytes(VERIFIER_BYTE_COUNT));
    const codeChallenge = base64ToBase64Url(await platform.sha256Base64(codeVerifier));
    const { authorizeUrl } = await callServer({ action: 'start', returnUrl, codeChallenge });
    if (!isSplitwiseAuthorizeUrl(authorizeUrl)) {
      throw new SplitwiseLinkError('unexpectedReply', 'The sign-in server did not send a Splitwise address');
    }
    if (isUnlinkedSince()) return { status: 'closed' };
    // Saved before the browser opens: the system may close the app while the browser is showing.
    await inStorageOrder(() => secureStorage.set(signInKey, JSON.stringify({ codeVerifier })));
    account.recentExchanges = [];
    let browserResult: { type: string; url?: string };
    try {
      browserResult = await platform.openAuthSession(authorizeUrl, returnUrl);
    } catch {
      return { status: 'failed' };
    }
    if (isUnlinkedSince()) return { status: 'closed' };
    if (browserResult.type === 'success' && browserResult.url) return (await finishFromUrl(browserResult.url)) ?? { status: 'failed' };
    // On some phones the browser reports itself closed while the app's link route is already finishing the sign-in.
    const outcomes = await Promise.allSettled(account.recentExchanges);
    // An old link delivered again says nothing about this sign-in, and its failure must not hide a link that was made.
    const done = outcomes.flatMap((outcome) => (outcome.status === 'fulfilled' && !outcome.value.isRepeated ? [outcome.value.result] : []));
    const failure = outcomes.find((outcome) => outcome.status === 'rejected');
    const result = done.at(-1);
    if (result) return result;
    if (failure) throw failure.reason;
    return { status: 'closed' };
  }

  function link(): Promise<LinkResult> {
    account.linking ??= signIn().finally(() => {
      account.linking = null;
    });
    return account.linking;
  }

  function unlink(): Promise<void> {
    account.unlinkCount += 1;
    account.exchanges.clear();
    account.recentExchanges = [];
    return inStorageOrder(async () => {
      await secureStorage.delete(connectionKey);
      await secureStorage.delete(signInKey);
    });
  }

  /** Forgets the connection only if it still holds the refused token, so a slow old call cannot undo a new link. */
  function forgetToken(refusedToken: string): Promise<void> {
    return inStorageOrder(async () => {
      if ((await read())?.accessToken !== refusedToken) return;
      await secureStorage.delete(connectionKey);
    });
  }

  const accountClient = clientWith({ accessToken: async () => (await read())?.accessToken ?? null, onAccessEnded: forgetToken });
  // Shared by every link object of the account, so that sendExpense sees when a reference is already being sent.
  clientDetails.set(accountClient, { sleep: platform.sleep ?? defaultSleep, sendGroup: account });

  /** A client that reads the saved token for each call. */
  const client = (): SplitwiseClient => accountClient;

  return { link, finishFromUrl, read, unlink, client };
}

export type SplitwiseLink = ReturnType<typeof createSplitwiseLinkWith>;
