import type { Sleep } from '../http.ts';

type ClientDetails = {
  sleep: Sleep;
  /** Clients with the same group act for one account, and see each other's sends. */
  sendGroup: object;
};

/** What safe sending needs to know about a client, kept apart from the client's own methods. */
export const clientDetails = new WeakMap<object, ClientDetails>();
