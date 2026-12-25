// Error text from a network library, a database driver or a server can repeat what it was given, so every known secret
// is cut out before that text is passed on.

/** A secret as it is, and as JSON and an address write it. */
function writtenForms(secret: string): string[] {
  const forms = [secret, JSON.stringify(secret).slice(1, -1)];
  try {
    forms.push(encodeURIComponent(secret));
  } catch {
    // Text that is not valid Unicode has no encoded form.
  }
  return forms;
}

export function redactText(text: string, secrets: readonly (string | null | undefined)[]): string {
  const forms = secrets.flatMap((secret) => (secret ? writtenForms(secret) : []));
  // Longest first, so that a secret inside another one does not leave the rest of it behind.
  forms.sort((first, second) => second.length - first.length);
  return forms.reduce((redacted, form) => redacted.split(form).join('[hidden]'), text);
}

/** A fresh Error with only the name and the cleaned message: other properties of the original may hold secrets. */
export function redactedError(error: unknown, secrets: readonly (string | null | undefined)[]): Error {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unknown error';
  const redacted = new Error(redactText(message, secrets));
  if (error instanceof Error) redacted.name = error.name;
  return redacted;
}

/** Shorter query values, such as ids, are not worth cutting out: doing so would garble the message. */
const SHORTEST_HIDDEN_VALUE = 6;
const SECRET_FIELD_NAME = /password|secret|token/i;

/** Every text inside a secret field, and inside any object below it. */
function secretTextsIn(value: unknown, isSecret: boolean): string[] {
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([name, inner]) => secretTextsIn(inner, isSecret || SECRET_FIELD_NAME.test(name)));
  }
  return isSecret && value !== undefined && value !== null ? [String(value)] : [];
}

/** What a caller's own request may carry that must not be repeated in an error: query values and secret fields. */
export function secretsOfRequest(query: Record<string, unknown> = {}, body: Record<string, unknown> = {}): string[] {
  const queryValues = Object.values(query)
    .map((value) => String(value ?? ''))
    .filter((value) => value.length >= SHORTEST_HIDDEN_VALUE);
  return [...queryValues, ...secretTextsIn(body, false)];
}
