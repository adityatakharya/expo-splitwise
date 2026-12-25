import { SplitwiseInputError } from '../errors.ts';
import { requireId, requireText } from './input.ts';
import { hasText, isRecord, type UnknownRecord } from './values.ts';

/** Someone to add or bill: a Splitwise user by id, or a person by email, who may not use Splitwise yet. */
export type PersonInput = { userId: number } | { email: string; firstName?: string; lastName?: string };

/** The same, where Splitwise needs the full name with the email. */
export type NamedPersonInput = { userId: number } | { email: string; firstName: string; lastName: string };

/** A person in the field names Splitwise expects. */
export function personFields(person: PersonInput, options: { isNameRequired: boolean }): UnknownRecord {
  if (!isRecord(person)) throw new SplitwiseInputError('badPerson', 'Each person needs a userId or an email');
  if ('userId' in person && person.userId !== undefined) return { user_id: requireId(person.userId, 'userId') };
  const { email, firstName, lastName } = person as { email?: unknown; firstName?: string; lastName?: string };
  if (!hasText(email)) throw new SplitwiseInputError('badPerson', 'Each person needs a userId or an email');
  if (options.isNameRequired) {
    requireText(firstName, 'firstName');
    requireText(lastName, 'lastName');
  }
  return {
    email,
    ...(hasText(firstName) ? { first_name: firstName } : {}),
    ...(hasText(lastName) ? { last_name: lastName } : {}),
  };
}

/** Splitwise takes a list of people as flat names: users__0__user_id, users__1__email and so on. */
export function flattenUsers(users: UnknownRecord[]): UnknownRecord {
  return Object.fromEntries(users.flatMap((user, index) => Object.entries(user).map(([name, value]) => [`users__${index}__${name}`, value])));
}
