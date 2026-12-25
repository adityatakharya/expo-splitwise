# Changelog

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
