# Changelog

## Unreleased

- `sendExpense` no longer adds an expense again after the user deleted it in Splitwise and its id was not saved. It returns
  `{ status: 'deleted' }`, and adds it again only with `shouldAddAgain: true`.
- A HEIC photo given as a receipt is refused with `badReceipt`, because Splitwise does not accept it.
- The README and the Expo example give `currencyCode` on every new expense and payment.
- The README installs the Expo modules with `npx expo install`, which picks the versions that fit the app.

## 0.1.0

First version.

- All 27 documented Splitwise API calls, with time limits, safe retries and typed errors.
- Exact money, equal and exact shares, safe sending by reference and matching people.
- Sign-in for Expo apps and a `Request` to `Response` sign-in server.
- A receipt photo or PDF on an expense.
- `expenses.recordPayment` and `expenses.createDebt`.
- `client.request` for any other call.
- A time limit per call, a settable number of read retries and `onCall` to watch calls.
- `fetchOwnerToken` for scripts on the app owner's own account.
- Sign-in helpers for a website: `createWebSignIn` and `fetchUserToken`.
