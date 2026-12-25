// Shared by both functions. Set the secrets SPLITWISE_CLIENT_ID and SPLITWISE_CLIENT_SECRET; Supabase provides the rest.
import postgres from 'npm:postgres@3.4.5';
import { createSplitwiseSignInServer } from 'npm:expo-splitwise@0.1.0/server';
import { createSqlStore } from './store.ts';

const AUTH_TIMEOUT_MS = 10_000;

const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
const sql = postgres(Deno.env.get('SUPABASE_DB_URL') ?? '', { prepare: false, max: 1 });

/** Null only when Supabase refuses the login. A slow or failing check throws, so it is not reported as signed out. */
async function getCallerId(request: Request): Promise<string | null> {
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return null;
  const response = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { Authorization: authorization, apikey: Deno.env.get('SUPABASE_ANON_KEY') ?? '' },
    signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error(`Supabase Auth answered ${response.status}`);
  const user: { id?: unknown } = await response.json();
  return typeof user.id === 'string' ? user.id : null;
}

export const signInServer = createSplitwiseSignInServer({
  clientId: Deno.env.get('SPLITWISE_CLIENT_ID') ?? '',
  clientSecret: Deno.env.get('SPLITWISE_CLIENT_SECRET') ?? '',
  callbackUrl: `${supabaseUrl}/functions/v1/splitwise-callback`,
  allowedReturnUrls: ['myapp://splitwise'],
  store: createSqlStore(sql),
  getCallerId,
});
