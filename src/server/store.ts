// What the server keeps while a sign-in is under way. It never holds an access token.

export type NewSignIn = {
  stateHash: string;
  callerId: string;
  returnUrl: string;
  codeChallenge: string;
  expiresAtMs: number;
};

export type SignInStore = {
  create(signIn: NewSignIn): Promise<void>;
  /**
   * Saves the code and finish hash on an unexpired sign-in that has no code yet. Must check and write in one atomic
   * step, so a state is used once. Null when there is no such sign-in.
   */
  approve(approval: { stateHash: string; code: string; finishHash: string; nowMs: number }): Promise<{ returnUrl: string } | null>;
  /** Atomically deletes an unexpired sign-in that has no code yet. Null when there is no such sign-in. */
  cancel(cancellation: { stateHash: string; nowMs: number }): Promise<{ returnUrl: string } | null>;
  /** The unexpired, approved sign-in with this finish hash that this caller started. */
  find(search: { finishHash: string; callerId: string; nowMs: number }): Promise<{ code: string; codeChallenge: string } | null>;
  remove(signIn: { finishHash: string; callerId: string }): Promise<void>;
  removeExpired(nowMs: number): Promise<void>;
};

/**
 * For development and tests only: sign-ins are lost on restart and are not shared between server instances. Use a
 * database in production.
 */
export function createMemoryStore(): SignInStore {
  type Row = NewSignIn & { code?: string; finishHash?: string };
  const rows = new Map<string, Row>();

  const waitingRow = (stateHash: string, nowMs: number) => {
    const row = rows.get(stateHash);
    return row && row.code === undefined && row.expiresAtMs > nowMs ? row : null;
  };
  const approvedRow = (finishHash: string, callerId: string) =>
    [...rows.values()].find((row) => row.finishHash === finishHash && row.callerId === callerId);

  return {
    async create(signIn) {
      rows.set(signIn.stateHash, { ...signIn });
    },
    async approve({ stateHash, code, finishHash, nowMs }) {
      const row = waitingRow(stateHash, nowMs);
      if (!row) return null;
      row.code = code;
      row.finishHash = finishHash;
      return { returnUrl: row.returnUrl };
    },
    async cancel({ stateHash, nowMs }) {
      const row = waitingRow(stateHash, nowMs);
      if (!row) return null;
      rows.delete(stateHash);
      return { returnUrl: row.returnUrl };
    },
    async find({ finishHash, callerId, nowMs }) {
      const row = approvedRow(finishHash, callerId);
      return row?.code !== undefined && row.expiresAtMs > nowMs ? { code: row.code, codeChallenge: row.codeChallenge } : null;
    },
    async remove({ finishHash, callerId }) {
      const row = approvedRow(finishHash, callerId);
      if (row) rows.delete(row.stateHash);
    },
    async removeExpired(nowMs) {
      for (const row of rows.values()) if (row.expiresAtMs <= nowMs) rows.delete(row.stateHash);
    },
  };
}
