// The server's replies. The phone part reads these codes, so both sides share this list.

export const SIGN_IN_ERRORS = {
  methodNotAllowed: { status: 405, message: 'Use POST' },
  badRequest: { status: 400, message: 'The request is not valid' },
  returnUrlNotAllowed: { status: 400, message: 'The return URL is not allowed' },
  notSignedIn: { status: 401, message: 'The caller is not signed in' },
  loginCheckFailed: { status: 503, message: 'The login could not be checked' },
  expired: { status: 400, message: 'The sign-in has expired or belongs to another account' },
  signInRefused: { status: 400, message: 'Splitwise did not accept the sign-in' },
  timeout: { status: 504, message: 'Splitwise did not answer in time' },
  unreachable: { status: 502, message: 'Splitwise could not be reached' },
  busy: { status: 429, message: 'Splitwise is limiting requests' },
  down: { status: 502, message: 'Splitwise is having problems' },
  unexpectedReply: { status: 502, message: 'Splitwise sent an unexpected reply' },
  misconfigured: { status: 500, message: 'The server is not set up correctly' },
  serverError: { status: 500, message: 'The server could not complete the request' },
} as const;

export type SignInErrorCode = keyof typeof SIGN_IN_ERRORS;

export const PRIVATE_REPLY_HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

export function jsonReply(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...PRIVATE_REPLY_HEADERS, 'Content-Type': 'application/json', ...headers },
  });
}

export function errorReply(code: SignInErrorCode, retryAfterMs?: number): Response {
  const { status, message } = SIGN_IN_ERRORS[code];
  const headers: Record<string, string> = retryAfterMs === undefined ? {} : { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) };
  return jsonReply({ error: { code, message } }, status, headers);
}

export function textReply(status: number, text: string): Response {
  return new Response(text, { status, headers: { ...PRIVATE_REPLY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } });
}

export function redirectReply(location: string): Response {
  return new Response(null, { status: 302, headers: { ...PRIVATE_REPLY_HEADERS, Location: location } });
}
