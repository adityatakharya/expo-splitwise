<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/adityatakharya/expo-splitwise/main/.github/assets/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/adityatakharya/expo-splitwise/main/.github/assets/banner-light.svg">
  <img src="https://raw.githubusercontent.com/adityatakharya/expo-splitwise/main/.github/assets/banner-light.svg" alt="expo-splitwise: an app links Splitwise, and a bill of 10.00 is sent there as shares of 3.34, 3.33 and 3.33" width="100%">
</picture>

**Add Splitwise to your Expo app: sign-in, groups, expenses and bill splitting.**

[![npm version](https://img.shields.io/npm/v/expo-splitwise?style=flat-square&color=5B5BD6)](https://www.npmjs.com/package/expo-splitwise)
[![Checks](https://img.shields.io/github/actions/workflow/status/adityatakharya/expo-splitwise/check.yml?branch=main&style=flat-square&label=checks)](https://github.com/adityatakharya/expo-splitwise/actions/workflows/check.yml)
[![Expo SDK 53 or later](https://img.shields.io/badge/Expo%20SDK-53%2B-000020?style=flat-square&logo=expo&logoColor=white)](https://docs.expo.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-included-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![MIT licence](https://img.shields.io/badge/licence-MIT-E5734F?style=flat-square)](https://github.com/adityatakharya/expo-splitwise/blob/main/LICENSE)

[Install](#install) • [Quick start](#quick-start) • [Send an expense](#send-an-expense-safely) • [Errors](#errors) • [Reference](#reference)

</div>

> **Unofficial SDK**, not made or endorsed by Splitwise. Its free API may not be used with a fee-based service; for that,
> contact developers@splitwise.com.

## Features

- **Sign-in included.** Users link Splitwise from the phone. Your client secret stays on your server.
- **Splits that add up.** Shares that don't match the total are refused before anything is sent.
- **Fewer duplicates.** `sendExpense` looks for an interrupted expense before adding it again.
- **Clear errors.** Each failure says what went wrong and whether the change may already have been saved.
- **The whole documented API.** All 27 calls, fully typed.

## Install

Pick one way.

### Using AI

Paste this into Claude Code, Cursor, Codex or another coding agent. It installs the package and sets it up in
your app.

```text
Install expo-splitwise in this project. Then read node_modules/expo-splitwise/README.md
and follow its "Instructions for AI agents" section.
```

### Manually

Run this, then follow the [quick start](#quick-start).

```sh
npm install expo-splitwise
npx expo install expo-web-browser expo-secure-store expo-crypto
```

`npx expo install` picks the versions that fit your app's Expo SDK.

### Requirements

You need Expo SDK 53 or later, a server, and your own user sign-in.

## Quick start

### 1. Register your app with Splitwise

Register at https://secure.splitwise.com/apps. You get a key (the client id) and a secret. Set the callback URL to the
address your server will serve the callback on. The secret stays on your server and never goes into the phone app.

### 2. Run the sign-in server

```ts
import { createMemoryStore, createSplitwiseSignInServer } from 'expo-splitwise/server';

const signInServer = createSplitwiseSignInServer({
  clientId: 'your-client-id',
  clientSecret: 'your-client-secret',
  callbackUrl: 'https://api.example.com/splitwise/callback',
  allowedReturnUrls: ['myapp://splitwise'],
  store: createMemoryStore(), // development only
  // Replace with your own login check: this one treats everyone as the same user.
  getCallerId: (request) => (request.headers.get('Authorization') === 'Bearer demo' ? 'user-1' : null),
});

export const signIn = (request: Request) => signInServer.handleAction(request); // POST
export const callback = (request: Request) => signInServer.handleCallback(request); // GET
```

Both handlers take a web `Request` and return a `Response`. Ready examples: [Supabase](https://github.com/adityatakharya/expo-splitwise/tree/main/examples/supabase),
[Node](https://github.com/adityatakharya/expo-splitwise/tree/main/examples/node) and an [Expo screen](https://github.com/adityatakharya/expo-splitwise/tree/main/examples/expo).

### 3. Link from the app

```ts
import { createSplitwiseLink } from 'expo-splitwise/expo';

const splitwise = createSplitwiseLink({
  accountId: 'your-user-id',
  serverUrl: 'https://api.example.com/splitwise/sign-in',
  getHeaders: () => ({ Authorization: 'Bearer your-session-token' }),
  returnUrl: 'myapp://splitwise',
});

const result = await splitwise.link();
if (result.status === 'linked') console.log(`Linked as ${result.connection.name}`);

const groups = await splitwise.client().groups.list();
console.log(groups.map((group) => group.name));
```

Register the `myapp` scheme in your app config. If the system may close your app during sign-in, see "Linking in detail"
in the [reference](#reference).

### How sign-in works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/adityatakharya/expo-splitwise/main/.github/assets/sign-in-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/adityatakharya/expo-splitwise/main/.github/assets/sign-in-light.svg">
  <img src="https://raw.githubusercontent.com/adityatakharya/expo-splitwise/main/.github/assets/sign-in-light.svg" alt="Sign-in steps between your app, your server and Splitwise" width="100%">
</picture>

## Send an expense safely

A send that times out may still have reached Splitwise. `sendExpense` puts your reference on the last line of the notes
and looks for it before creating. When the attempt just before got no answer, it also waits 5 seconds and looks again.
That makes a second copy unlikely, not impossible: see "Results and limits of `sendExpense`" in the [reference](#reference).

```ts
import { equalShares, sendExpense, type SplitwiseClient } from 'expo-splitwise';

declare const client: SplitwiseClient;
declare const savedExpenseId: number | undefined;

const result = await sendExpense(client, {
  reference: 'bill-3f9a6c1e8b2d4075', // your own id: the same on every attempt, never used for another expense
  savedExpenseId, // the id you stored after an earlier send
  expense: {
    description: 'Groceries',
    date: '2030-01-02T12:00:00Z',
    groupId: 1001,
    costInHundredths: 45_000,
    currencyCode: 'USD', // the currency of this bill
    shares: equalShares({ costInHundredths: 45_000, userIds: [1, 2], paidByUserId: 1 }),
  },
});
if (result.status === 'created' || result.status === 'updated') console.log(result.expenseId);
```

**Always give `currencyCode`.** Without it, Splitwise picks the currency, which may not be the one of the bill.
`client.currencies.list()` returns the codes.

## Errors

API calls throw `SplitwiseError` with `kind`, `status`, `splitwiseReason`, `retryAfterMs` and `mayHaveBeenApplied`.
The message is for developers; write your own words for users.

**When `mayHaveBeenApplied` is true, a change may already be in Splitwise. Do not simply repeat it:** look first, or send
expenses with `sendExpense`. This can happen with `timeout`, `unreachable`, `down`, `cancelled` and `unexpectedReply`.

```ts
import { isSplitwiseError, type SplitwiseClient } from 'expo-splitwise';

declare const client: SplitwiseClient;

try {
  await client.expenses.delete(1001);
} catch (error) {
  if (!isSplitwiseError(error)) throw error;
  if (error.mayHaveBeenApplied) console.log('Check before trying again');
  console.log(error.kind, error.splitwiseReason);
}
```

Reads are retried: by default up to twice after a timeout, a lost connection or a 5xx, and once when limited, unless Splitwise asks
for more than 10 seconds. **Writes are sent exactly once.**

<details>
<summary><b>Every error kind</b></summary>

| Kind | Meaning | What to do when `mayHaveBeenApplied` is false |
|---|---|---|
| `notLinked` | There is no token | Ask the user to link |
| `accessEnded` | 401: Splitwise no longer accepts the token | Ask the user to link again |
| `forbidden` | 403 | The user may not do this |
| `notFound` | 404 | It is gone, or was never visible |
| `busy` | 429 | Wait `retryAfterMs` |
| `down` | 5xx | Try again later |
| `refused` | Splitwise said no, sometimes with status 200 | Show or log `splitwiseReason` |
| `timeout` | No full answer in time | Try again |
| `unreachable` | No connection | Try again when online |
| `cancelled` | Your signal cancelled it | Nothing |
| `unexpectedReply` | A success that could not be read | Report it |

Input that would be wrong is refused before anything is sent, with `SplitwiseInputError` and a `code`.

</details>


## Reference

Open what you need.

<details>
<summary><b>Three imports</b></summary>

| Import | Runs on | Holds |
|---|---|---|
| `expo-splitwise` | Phone or server | All 27 documented API calls, money and shares, safe sending, matching people |
| `expo-splitwise/expo` | Expo app | Sign-in, with the token in the phone's secure storage |
| `expo-splitwise/server` | Your server | The one part that needs your client secret |

The root and server imports need nothing else installed, so a server needs only `npm install expo-splitwise`. The root
import also works in React Native 0.79 or later without Expo. ESM only; servers need Node 20.19 or later, or another
runtime with web `Request` and `Response`.

</details>

<details>
<summary><b>Every method</b></summary>

Create a client from `splitwise.client()`, or from a token you already hold:

```ts
import { createSplitwiseClient, notificationTypeNames } from 'expo-splitwise';

const client = createSplitwiseClient({
  accessToken: 'a-token', // or a function returning the token or null
  timeoutMs: 15_000,
  onAccessEnded: (refusedToken) => console.log('Link again', refusedToken.length),
});

const me = await client.users.getCurrent();
await client.users.get(1001);
if (me.firstName) await client.users.update(me.id, { firstName: me.firstName }); // or lastName, email, locale, defaultCurrency

await client.groups.list(); // group 0, expenses outside any group, is left out
const group = await client.groups.create({ name: 'Trip', groupType: 'trip' });
await client.groups.get(group.id);
await client.groups.addUser(group.id, { email: 'ravi@example.com', firstName: 'Ravi', lastName: 'Rao' });
await client.groups.removeUser(group.id, 1002);
await client.groups.delete(group.id); // also destroys its expenses
await client.groups.restore(group.id);

await client.friends.list();
await client.friends.get(1002);
await client.friends.create({ email: 'asha@example.com', firstName: 'Asha' });
const { added, reasons } = await client.friends.createMany([{ email: 'meera@example.com', firstName: 'Meera' }]);
await client.friends.delete(1002);

await client.expenses.list({ groupId: group.id, limit: 20 }); // one page, may include deleted expenses
for await (const expense of client.expenses.listAll({ groupId: group.id })) console.log(expense.description);
const expense = await client.expenses.create({
  description: 'Dinner',
  groupId: group.id,
  costInHundredths: 90_000,
  currencyCode: 'USD',
  shouldSplitEqually: true, // or give `shares`
});
await client.expenses.get(expense.id);
await client.expenses.update(expense.id, { description: 'Dinner and dessert' });
await client.expenses.delete(expense.id);
await client.expenses.restore(expense.id);

await client.comments.list(expense.id);
const comment = await client.comments.create(expense.id, 'Thanks');
await client.comments.delete(comment.id);

const [latest] = await client.notifications.list({ limit: 10 });
if (latest?.type !== undefined) console.log(notificationTypeNames[latest.type]);
await client.currencies.list(); // needs no login
await client.categories.list(); // needs no login

console.log(added.length, reasons);
```

Every method also takes `{ signal, timeoutMs }` as its last argument: `signal` cancels the call, and `timeoutMs` replaces
the client's time limit for that call. Reply fields are in camelCase, and fields Splitwise adds later are kept.

</details>

<details>
<summary><b>Linking in detail</b></summary>

The system can close your app while the browser is open, so also pass
the link that opened your app to `finishFromUrl`:

```ts
import { createSplitwiseLink } from 'expo-splitwise/expo';

declare const splitwise: ReturnType<typeof createSplitwiseLink>;
declare const openedUrl: string;

const result = await splitwise.finishFromUrl(openedUrl); // null when the link is not from Splitwise sign-in
if (result?.status === 'linked') console.log('Linked');
```

| `link()` result | Meaning |
|---|---|
| `linked` | Done; `connection` holds `userId`, `name` and `accessToken` |
| `cancelled` | The user refused on Splitwise's page |
| `closed` | The browser was closed with no answer |
| `failed` | Splitwise sent back an error, or the browser could not open |

Server and network failures throw `SplitwiseLinkError`, with one of these `kind`s:

| Kind | What to do |
|---|---|
| `notSignedIn` | Ask the user to sign in to your app again |
| `expired` | Start linking again |
| `timeout`, `unreachable`, `busy`, `down`, `loginCheckFailed` | Try again shortly; `retryAfterMs` may be set |
| `signInRefused` | Start linking again; if it repeats, check your Splitwise app settings |
| `misconfigured` | Fix the setup: server address, return URL list, client id and secret |
| `unexpectedReply` | Start linking again; if it repeats, check that `serverUrl` is your sign-in server |
| `storageFailed` | The phone's secure storage failed. Try again; `unlink()` clears data that can no longer be read |

`read()` returns the saved connection or null, and `unlink()` forgets it on this phone. Each `accountId` has its own
connection. A link that was already used gives `linked` with the current
connection, or `closed` after `unlink()`.

Optional settings: `timeoutMs` for calls to Splitwise (15 seconds) and `serverTimeoutMs` for calls to your server (30
seconds; keep it longer than the server's own `timeoutMs`). `fetch` replaces the app's own for both.

</details>

<details>
<summary><b>Linking problems</b></summary>

| When linking gives | Likely cause | Do this |
|---|---|---|
| `misconfigured` | Wrong client id or secret, wrong server address, or a return link that isn't allowed | Compare your server's settings with your app's page on Splitwise |
| `expired` | More than 10 minutes passed, or another account started the sign-in | Link again |
| `closed` after approving | The return link did not open the app | Check your app's scheme and `allowedReturnUrls` |

</details>

<details>
<summary><b>Money and shares</b></summary>

Amounts you send are whole **hundredths** of the currency unit, in every currency: 12.50 dollars is `1250`, and 500 yen
is `50000`. Amounts in replies are Splitwise's own text.

```ts
import { equalShares, exactShares, hundredthsToText, textToHundredths } from 'expo-splitwise';

equalShares({ costInHundredths: 1000, userIds: [1, 2, 3], paidByUserId: 1 }); // owed 334, 333, 333
equalShares({ costInHundredths: 50_000, userIds: [1, 2, 3], paidByUserId: 1, smallestUnitInHundredths: 100 }); // yen
exactShares({ costInHundredths: 900, paidByUserId: 1, owed: [{ userId: 2, owedInHundredths: 900 }] });

hundredthsToText(1250); // "12.50"
textToHundredths('12.5'); // 1250

// Balances can be negative, and textToHundredths takes no sign.
const balance = '-5.02';
const signedHundredths = (balance.startsWith('-') ? -1 : 1) * textToHundredths(balance.replace('-', ''));
console.log(signedHundredths);
```

`checkShares` runs whenever you give shares, and is exported for your own forms.

</details>

<details>
<summary><b>Results and limits of <code>sendExpense</code></b></summary>

| Result | Meaning |
|---|---|
| `created`, `updated` | Store `expenseId` |
| `deleted` | The expense was deleted in Splitwise: the saved one, or one found by its reference |
| `notVisible` | Splitwise will not show the saved expense: it was deleted, or this user can no longer see it |

For `deleted` and `notVisible`, call again with `shouldAddAgain: true` only after the user agrees. When the expense is
only hidden from this user, adding it again makes a duplicate.

The reference is 8 to 100 letters, digits, spaces or `. _ : # -`, with no space at either end. The same reference sent
twice at once from one client throws `alreadySending`. Make it unique across everyone using your app, for example from
random bytes: an expense that carries the same reference is **updated**, whoever added it.

Limits. Splitwise has no way to say "add this only once", so:

- A create that Splitwise finishes only after the second look is added twice. Earlier attempts are
  remembered until the app restarts, and only by the same client: use `splitwise.client()`, or keep one client.
- Two phones sending at the same moment need a lock in your own app.
- Until its id is saved, an expense whose date moved by more than a day is not found, unless this client
  remembers the earlier date. Keep the same date on every attempt.
- An update replaces the notes.

</details>

<details>
<summary><b>Matching your people to group members</b></summary>

```ts
import { matchPeople, type SplitwiseClient } from 'expo-splitwise';

declare const client: SplitwiseClient;

const { members } = await client.groups.get(1001);
const { matched, unmatched, unpairedMembers } = matchPeople(
  [{ personId: 'p1', name: 'Asha Iyer', email: 'asha@example.com', userId: null }],
  members,
);
console.log(matched.get('p1'), unmatched, unpairedMembers.length);
```

The order is: an earlier pairing (`userId`), email, full name, first name. A pair is made only when exactly one person
fits exactly one member. Anything else is left unmatched with reason `tie` or `none`, for the user to decide.

</details>

<details>
<summary><b>Payments and debts</b></summary>

`recordPayment` writes down that one person has paid another, outside the app. **It moves no money.** `createDebt` is an
ordinary expense that one person paid and the other owes in full. Both use group 0, outside any group, unless you give
`groupId`; the amount must be above 0 and the two people different. A payment is described as "Payment" unless you give
`description`.

```ts
import type { SplitwiseClient } from 'expo-splitwise';

declare const client: SplitwiseClient;

// "Ravi paid Asha back 500"
const payment = await client.expenses.recordPayment({ fromUserId: 1002, toUserId: 1001, amountInHundredths: 50_000, currencyCode: 'USD' });
if (!payment.payment) console.log('Splitwise saved this as an ordinary expense');

await client.expenses.createDebt({ owedToUserId: 1001, owedByUserId: 1002, amountInHundredths: 25_000, currencyCode: 'USD', description: 'Taxi' });
```

Splitwise does not document creating a payment. The `payment` field of the returned expense shows whether it took it as
one. To send a payment with the protection of [`sendExpense`](#send-an-expense-safely):

```ts
import { paymentShares, sendExpense, type SplitwiseClient } from 'expo-splitwise';

declare const client: SplitwiseClient;

const payment = { fromUserId: 1002, toUserId: 1001, amountInHundredths: 50_000 };
await sendExpense(client, {
  reference: 'payment-7c1d9e4b2a60f853',
  expense: {
    description: 'Payment',
    isPayment: true,
    date: '2030-01-02T12:00:00Z',
    groupId: 0,
    costInHundredths: payment.amountInHundredths,
    currencyCode: 'USD',
    shares: paymentShares(payment), // any other split is refused
  },
});
```

</details>

<details>
<summary><b>Receipt photos</b></summary>

`expenses.create`, `expenses.update` and `sendExpense` take a `receipt`, an image or a PDF. Splitwise's API
documentation does not describe this field, so try it with a test account first. A photo may need a longer time limit.
Splitwise judges the file by its name: its list names jpg, jpeg, gif, png, bmp, webp and pdf among others, but not the
HEIC photos iPhones make. Those are refused with `badReceipt`, so convert them first. A `Blob` without a name is named
after its type.

```ts
import type { SplitwiseClient } from 'expo-splitwise';

declare const client: SplitwiseClient;
declare const photo: Blob; // or a File, whose name is sent too

await client.expenses.update(1001, { receipt: photo }, { timeoutMs: 60_000 });
await client.expenses.update(1001, { receipt: { uri: 'file:///receipt.jpg', name: 'receipt.jpg', type: 'image/jpeg' } });
```

**In an Expo app, pick the form by the `fetch` your app uses.** Current Expo versions replace React Native's `fetch` with
their own, which cannot send a plain `{ uri, name, type }` object: `badReceipt` is thrown. Give it a `File` from
`expo-file-system` (`receipt: new File(uri)`) instead. The plain object is for React Native's own `fetch`,
which in turn may not take a `Blob`. A file that cannot be read is refused with `badReceipt` before anything is sent.

</details>

<details>
<summary><b>Server setup</b></summary>

| Setting | Meaning |
|---|---|
| `clientId`, `clientSecret` | From Splitwise |
| `callbackUrl` | Where `handleCallback` is served, as registered with Splitwise |
| `allowedReturnUrls` | Your app's return links, without their query, matched exactly |
| `isExpoGoAllowed` | Also allow Expo Go links (`exp://`) to localhost or a private network address. For a tunnel, list its exact link in `allowedReturnUrls` too. Development only |
| `store` | A `SignInStore`. `createMemoryStore()` is for development only |
| `getCallerId` | Your login check, from the headers only: the user's id, null when signed out, throw when it cannot be checked |
| `getPageText` | Optional. Your own words, in any language, for the pages a user can see in the browser: `incomplete`, `expired` and `failed` |
| `timeoutMs`, `fetch`, `onError` | Optional |

A `SignInStore` has `create`, `approve`, `cancel`, `find`, `remove` and `removeExpired`. `approve` and `cancel` must be
single atomic steps. [`examples/supabase`](https://github.com/adityatakharya/expo-splitwise/tree/main/examples/supabase) has a SQL version and its table.

`handleAction` takes `POST` with JSON: `start` returns `{ authorizeUrl }` and `finish` returns `{ accessToken }`.
Failures are `{ error: { code, message } }`. Add your own rate limit in front of it.

</details>

<details>
<summary><b>Any other call</b></summary>

`client.request` reaches an address this package has no method for, with the same time limit, retries, refusal check and
errors. The reply comes back in camelCase, and nothing else in it is checked. `path` is a name with an optional id, such
as `get_user/1001`. Only a `GET` is retried, so use `POST` for anything that changes data.

```ts
import type { SplitwiseClient } from 'expo-splitwise';

declare const client: SplitwiseClient;

await client.request({ method: 'GET', path: 'test' });
await client.request({ method: 'GET', path: 'get_main_data', query: { limit: 1 } });
await client.request({ method: 'POST', path: 'create_comment', body: { expense_id: 1001, content: 'Thanks' }, shouldAllowErrors: true });
```

`shouldAllowErrors` returns the reply even when it lists errors. Check the reply yourself then.

</details>

<details>
<summary><b>Watching calls and retries</b></summary>

`onCall` is told about each HTTP attempt when it ends: `method`, `path`, `attempt`, `durationMs`, and `status` or
`errorKind` when there is one. It never gets the query, the body, the token or the reply. It is not waited for, and its
failure changes nothing. `maxReadRetries` is 0 to 5 (2 when left out); 0 also turns off the retry when limited.

```ts
import { createSplitwiseClient } from 'expo-splitwise';

createSplitwiseClient({
  accessToken: 'a-token',
  maxReadRetries: 1,
  onCall: ({ method, path, attempt, durationMs, errorKind }) => console.log(method, path, attempt, durationMs, errorKind),
});
```

`createSplitwiseLink` takes the same two settings.

</details>

<details>
<summary><b>A website that signs users in</b></summary>

A phone app uses the sign-in server above. For a website that keeps the token on its own server:

```ts
import { createWebSignIn, fetchUserToken } from 'expo-splitwise/server';

const app = { clientId: 'your-client-id', callbackUrl: 'https://example.com/splitwise/callback' };
const { url, state, codeVerifier } = await createWebSignIn(app); // keep state and codeVerifier in the user's session
console.log(url, state); // send the browser to url

// In the callback, first check that the returned state is the one in this browser's session.
declare const code: string;
const accessToken = await fetchUserToken({ ...app, clientSecret: 'your-client-secret', code, codeVerifier });
console.log(accessToken.length);
```

</details>

<details>
<summary><b>Your own account, for scripts</b></summary>

`fetchOwnerToken` gets a token for the Splitwise account that registered the app, using only the client id and secret.
Use it for scripts on your own data. **Never call it from an app**: the secret would ship inside it.

```ts
import { createSplitwiseClient } from 'expo-splitwise';
import { fetchOwnerToken } from 'expo-splitwise/server';

const accessToken = await fetchOwnerToken({ clientId: 'your-client-id', clientSecret: 'your-client-secret' });
await createSplitwiseClient({ accessToken }).groups.list();
```

It throws `SplitwiseError`: `refused` for a wrong id or secret, and otherwise the kind that fits.

</details>

## Security

- The client secret stays on your server, and the server never stores a token.
- The callback links nothing by itself. Finishing needs your app's login and the PKCE verifier kept on the phone that
  started, so forwarding a sign-in link is not enough to link someone else's Splitwise.
- State and finish token are random, stored only as hashes, last 10 minutes. A state works once,
  and a finish token stops working after the exchange succeeds.
- Custom schemes such as `myapp://` can be claimed by other apps. The finish token alone is not enough to get a token.
  The remaining risk is someone who starts a sign-in, forwards its link, and also has an app on the other person's phone
  that claims your scheme.
- The phone keeps the token in secure storage. `unlink()` removes it from the phone; it does not revoke it at Splitwise.
- Tokens, codes and the secret are removed from error messages.

## What was tested

Automated tests cover every documented call, every error kind, sign-in and safe sending, using made-up replies.

Almost every call and one full sign-in were also run against the real Splitwise, from Node. **Not yet tried:** sign-in on a
real device, adding or deleting friends, and Expo SDK 53 to 57 (the package was built into an SDK 58 app). The Supabase
example was only type-checked. Test your own flow before release.

## Contributing

Issues and pull requests are welcome at [adityatakharya/expo-splitwise](https://github.com/adityatakharya/expo-splitwise/issues). Run `npm ci` and `npm run check` before
opening one. Never include tokens or your client secret in an issue.

## Licence

[MIT](https://github.com/adityatakharya/expo-splitwise/blob/main/LICENSE)

## Instructions for AI agents

**You don't need to read or copy this part.** Your coding agent reads it when you use the prompt under
[Install](#install).

<details>
<summary><b>For your coding agent</b></summary>

```text
Integrate the expo-splitwise SDK into this project.

1. READ FIRST
- Install the package with this project's package manager (npm, pnpm, yarn or bun) if it is not
  installed yet, and read this README in full. Use it and the package's type definitions as the
  source of truth. Do not invent methods or options.
- Look at this project: Expo SDK version (53 or later is needed), app scheme, navigation, how users
  sign in, and which backend it has.

2. INTERVIEW ME (SKIPPABLE)
Ask whether I want to answer a few questions or take the standard route. If I say "standard" or
"skip", go to step 3. Otherwise ask only what the code does not already answer:
- What should users do with Splitwise: link only, view groups and balances, add expenses, record
  payments, attach receipts?
- Where should the sign-in server run: Supabase, Node or our existing backend?
- Which screen should hold the "Link Splitwise" button?
- Should the app's people be paired with Splitwise group members?

STANDARD ROUTE: use the project's existing backend, link and unlink from the settings screen (or the
closest one), list groups, and add an equally split expense with sendExpense. If there is no backend
or no user sign-in, stop and ask me, because linking needs both.

3. BUILD
- App: run `npx expo install expo-web-browser expo-secure-store expo-crypto`, which picks the
  versions that fit the app's Expo SDK. Create the link with createSplitwiseLink and pass the link
  that opened the app to finishFromUrl.
- Server: serve handleAction (POST) and handleCallback (GET) from createSplitwiseSignInServer, with
  getCallerId using this project's real login check. Use a persistent SignInStore;
  createMemoryStore is for development only. Examples:
  https://github.com/adityatakharya/expo-splitwise/tree/main/examples
- Make returnUrl in the app exactly match an entry in allowedReturnUrls on the server.
- Handle every link() status, SplitwiseLinkError and SplitwiseError kind that can occur, in this
  app's own wording and style.

4. RULES
- The client secret lives only in the server's environment. Never put it in the app, in an
  EXPO_PUBLIC_ variable or in git, and never ask me to paste it into this chat.
- Amounts are whole hundredths: 12.50 is 1250.
- Give currencyCode on every new expense and payment, from the currency the app shows.
- Give each expense one stable, unique reference, reuse it on every retry, and save the returned
  expenseId.
- When mayHaveBeenApplied is true, never simply repeat the call.
- Do not use Splitwise's logo, and do not suggest that Splitwise endorses this app.

5. FINISH
- Run this project's type check, lint and tests.
- Tell me what I must do myself: register the app at https://secure.splitwise.com/apps, the exact
  callback URL to enter there, and the server variables to set.
- List what you changed and what still needs testing on a real phone with a test account.
```

</details>
