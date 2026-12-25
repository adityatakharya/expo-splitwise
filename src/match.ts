// Pairs an app's own people with the members of a Splitwise group. A wrong pair bills the wrong person, so a pair is
// made only when exactly one person fits exactly one member.
import { SplitwiseInputError } from './errors.ts';
import { requireId, requireRecords } from './internal/input.ts';
import { joinName } from './internal/values.ts';

export type MatchPerson = {
  personId: string;
  name: string;
  email?: string | null | undefined;
  /** The member this person was paired with before. */
  userId?: number | null | undefined;
};

export type MatchMember = { id: number; firstName?: string | null; lastName?: string | null; email?: string | null };

export type MatchResult<Member extends MatchMember = MatchMember> = {
  /** personId to Splitwise user id. */
  matched: Map<string, number>;
  /** `tie`: more than one person or member fitted. `none`: nobody free fitted. */
  unmatched: { personId: string; reason: 'none' | 'tie' }[];
  unpairedMembers: Member[];
};

// A reply's name fields are not checked, so anything that is not text counts as blank.
const normalize = (text: unknown) => (typeof text === 'string' ? text : '').normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');

type MatchRound = {
  /** Whether this member fits this person. */
  fits: (person: MatchPerson, member: MatchMember) => boolean;
  /** Counts members already taken too, so a shared first name stays a tie. */
  isAmbiguousAmongAll?: boolean;
};

const isSameText = (first: string | null | undefined, second: string | null | undefined) =>
  normalize(first) !== '' && normalize(first) === normalize(second);

const ROUNDS: MatchRound[] = [
  { fits: (person, member) => person.userId === member.id },
  { fits: (person, member) => isSameText(person.email, member.email) },
  { fits: (person, member) => isSameText(person.name, joinName(member.firstName, member.lastName)) },
  { fits: (person, member) => isSameText(person.name, member.firstName), isAmbiguousAmongAll: true },
];

export function matchPeople<Member extends MatchMember>(people: readonly MatchPerson[], members: readonly Member[]): MatchResult<Member> {
  requireRecords(people, 'badPerson', 'people');
  requireRecords(members, 'badPerson', 'members');
  members.forEach((member) => requireId(member.id, 'A member id'));
  if (new Set(people.map((person) => person.personId)).size !== people.length) {
    throw new SplitwiseInputError('duplicatePerson', 'Two people have the same personId');
  }
  const uniqueMembers = [...new Map(members.map((member) => [member.id, member])).values()];
  const matched = new Map<string, number>();
  const takenIds = new Set<number>();
  const tiedPersonIds = new Set<string>();

  for (const { fits, isAmbiguousAmongAll } of ROUNDS) {
    const waiting = people.filter((person) => !matched.has(person.personId));
    const free = uniqueMembers.filter((member) => !takenIds.has(member.id));
    // Every pair is judged against the state at the start of the round, so the order of the lists changes nothing.
    const claims: [MatchPerson, Member][] = [];
    for (const person of waiting) {
      const candidates = (isAmbiguousAmongAll ? uniqueMembers : free).filter((member) => fits(person, member));
      const [candidate] = candidates;
      if (!candidate) continue;
      const isOnlyMember = candidates.length === 1;
      const isOnlyPerson = waiting.filter((other) => fits(other, candidate)).length === 1;
      if (isOnlyMember && takenIds.has(candidate.id)) continue;
      if (isOnlyMember && isOnlyPerson) claims.push([person, candidate]);
      else tiedPersonIds.add(person.personId);
    }
    for (const [person, member] of claims) {
      matched.set(person.personId, member.id);
      takenIds.add(member.id);
    }
  }

  return {
    matched,
    unmatched: people
      .filter((person) => !matched.has(person.personId))
      .map((person) => ({ personId: person.personId, reason: tiedPersonIds.has(person.personId) ? 'tie' : 'none' })),
    unpairedMembers: uniqueMembers.filter((member) => !takenIds.has(member.id)),
  };
}
