import type { SignInStore } from 'expo-splitwise/server';

/** The tagged-template query function of the `postgres` package. */
export type Sql = <Row>(strings: TemplateStringsArray, ...values: unknown[]) => PromiseLike<Row[]>;

const MILLISECONDS_PER_SECOND = 1000;

/** `approve` and `cancel` are single statements, which makes each state usable once. */
export function createSqlStore(sql: Sql): SignInStore {
  const seconds = (timeMs: number) => timeMs / MILLISECONDS_PER_SECOND;
  return {
    async create({ stateHash, callerId, returnUrl, codeChallenge, expiresAtMs }) {
      await sql`insert into private.splitwise_sign_ins (state_hash, caller_id, return_url, code_challenge, expires_at)
                values (${stateHash}, ${callerId}, ${returnUrl}, ${codeChallenge}, to_timestamp(${seconds(expiresAtMs)}))`;
    },
    async approve({ stateHash, code, finishHash, nowMs }) {
      const [row] = await sql<{ return_url: string }>`
        update private.splitwise_sign_ins set code = ${code}, finish_hash = ${finishHash}
         where state_hash = ${stateHash} and code is null and expires_at > to_timestamp(${seconds(nowMs)})
         returning return_url`;
      return row ? { returnUrl: row.return_url } : null;
    },
    async cancel({ stateHash, nowMs }) {
      const [row] = await sql<{ return_url: string }>`
        delete from private.splitwise_sign_ins
         where state_hash = ${stateHash} and code is null and expires_at > to_timestamp(${seconds(nowMs)})
         returning return_url`;
      return row ? { returnUrl: row.return_url } : null;
    },
    async find({ finishHash, callerId, nowMs }) {
      const [row] = await sql<{ code: string; code_challenge: string }>`
        select code, code_challenge from private.splitwise_sign_ins
         where finish_hash = ${finishHash} and caller_id = ${callerId} and expires_at > to_timestamp(${seconds(nowMs)})`;
      return row ? { code: row.code, codeChallenge: row.code_challenge } : null;
    },
    async remove({ finishHash, callerId }) {
      await sql`delete from private.splitwise_sign_ins where finish_hash = ${finishHash} and caller_id = ${callerId}`;
    },
    async removeExpired(nowMs) {
      await sql`delete from private.splitwise_sign_ins where expires_at <= to_timestamp(${seconds(nowMs)})`;
    },
  };
}
