// Small checks for values that arrive from outside the program, where nothing about their shape is promised.

export type UnknownRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Far deeper than any real reply, and far shallower than what would overflow the functions that walk one. */
const DEEPEST_NESTING = 100;

function isNestedTooDeeply(value: unknown): boolean {
  const waiting: [unknown, number][] = [[value, 1]];
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const [item, depth] = next;
    if (typeof item !== 'object' || item === null) continue;
    if (depth > DEEPEST_NESTING) return true;
    for (const child of Object.values(item)) waiting.push([child, depth + 1]);
  }
  return false;
}

/** Null when the text is not a JSON object, or is nested too deeply to be handled. */
export function parseJsonRecord(text: string): UnknownRecord | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) && !isNestedTooDeeply(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function joinName(firstName: string | null | undefined, lastName: string | null | undefined): string {
  return [firstName, lastName].filter(Boolean).join(' ');
}

/** For an app's own hook: its failure changes nothing here, and a slow promise is not waited for. */
export function runIgnoringFailure(hook: () => unknown): void {
  try {
    Promise.resolve(hook()).catch(() => {});
  } catch {
    // Reported nowhere on purpose: the hook is the only reporter there is.
  }
}
