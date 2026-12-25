// Each reader turns one Splitwise reply into what a method returns, and refuses a success that lacks what the method needs.
import { splitwiseReasonsOf } from '../errors.ts';
import { ReplyShapeError } from '../http.ts';
import { toCamelCase } from './camel-case.ts';
import { isPositiveInteger, isRecord, type UnknownRecord } from './values.ts';

function readObject<Result>(value: unknown, name: string): Result {
  if (!isRecord(value) || !isPositiveInteger(value['id'])) throw new ReplyShapeError(`has no valid ${name}`);
  return toCamelCase(value) as Result;
}

function requireList(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new ReplyShapeError(`has no list of ${name}`);
  return value;
}

export const readOne =
  <Result>(field: string) =>
  (reply: UnknownRecord): Result =>
    readObject<Result>(reply[field], field);

export const readList =
  <Result>(field: string) =>
  (reply: UnknownRecord): Result[] =>
    requireList(reply[field], field).map((item) => readObject<Result>(item, `entry in ${field}`));

/** The first of a list that must hold one, as after creating or updating an expense. */
export const readFirst =
  <Result>(field: string) =>
  (reply: UnknownRecord): Result =>
    readObject<Result>(requireList(reply[field], field)[0], `entry in ${field}`);

/** Splitwise lists expenses outside any group as a group with id 0, which is left out. */
export function readGroups<Result>(reply: UnknownRecord): Result[] {
  return requireList(reply['groups'], 'groups')
    .filter((group) => !isRecord(group) || group['id'] !== 0)
    .map((group) => readObject<Result>(group, 'entry in groups'));
}

/** An empty or cut-off reply, or another group's, must never look like the asked group with nobody in it. */
export const readGroupWithMembers =
  <Result>(groupId: number) =>
  (reply: UnknownRecord): Result => {
    const group = reply['group'];
    if (!isRecord(group) || group['id'] !== groupId) throw new ReplyShapeError('has no valid group');
    requireList(group['members'], 'members').forEach((member) => readObject(member, 'member'));
    return toCamelCase(group) as Result;
  };

export function readCurrencies<Result>(reply: UnknownRecord): Result[] {
  return requireList(reply['currencies'], 'currencies').map((currency) => {
    if (!isRecord(currency) || typeof currency['currency_code'] !== 'string') throw new ReplyShapeError('has a currency without a code');
    return toCamelCase(currency) as Result;
  });
}

export function readSuccess(reply: UnknownRecord): void {
  if (reply['success'] !== true) throw new ReplyShapeError('does not say whether it worked');
}

/** The person was added whether or not the reply describes them, so a missing description is not a failure. */
export function readAddedUser<Result>(reply: UnknownRecord): Result | null {
  readSuccess(reply);
  return isRecord(reply['user']) && isPositiveInteger(reply['user']['id']) ? readObject<Result>(reply['user'], 'user') : null;
}

/** Splitwise documents the updated user as the whole reply; a reply wrapped in `user` is read too. */
export function readUpdatedUser<Result>(reply: UnknownRecord): Result {
  return readObject<Result>(isRecord(reply['user']) ? reply['user'] : reply, 'user');
}

export const hasAddedUsers = (reply: UnknownRecord) => Array.isArray(reply['users']) && reply['users'].length > 0;

export function readAddedFriends<Result>(reply: UnknownRecord, clean: (text: string) => string): { added: Result[]; reasons: string[] } {
  return { added: readList<Result>('users')(reply), reasons: splitwiseReasonsOf(reply).map(clean) };
}
