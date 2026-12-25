import { isRecord } from './values.ts';

// A leading underscore is kept. Written without a lookbehind, which not every phone's JavaScript engine has.
const toCamelCaseName = (name: string) =>
  name.replace(/_+([a-z0-9])/g, (match, letter: string, position: number) => (position === 0 ? match : letter.toUpperCase()));

/** Renames every field at every depth, keeping the ones this package does not know about. */
export function toCamelCase(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toCamelCase);
  if (!isRecord(value)) return value;
  // fromEntries defines each name as the object's own property, so a reply cannot replace an object's prototype.
  return Object.fromEntries(Object.entries(value).map(([name, field]) => [toCamelCaseName(name), toCamelCase(field)]));
}
