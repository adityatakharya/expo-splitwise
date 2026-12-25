import { SplitwiseInputError } from '../errors.ts';
import { SPLITWISE_AUTHORIZE_URL } from '../internal/constants.ts';
import { toQueryString } from '../internal/encoding.ts';
import { hasText } from '../internal/values.ts';
import { codeChallengeOf, randomSecret } from './secrets.ts';

export function authorizeUrlOf(settings: { clientId: string; callbackUrl: string; state: string; codeChallenge: string }): string {
  const query = toQueryString({
    response_type: 'code',
    client_id: settings.clientId,
    redirect_uri: settings.callbackUrl,
    state: settings.state,
    code_challenge: settings.codeChallenge,
    code_challenge_method: 'S256',
  });
  return `${SPLITWISE_AUTHORIZE_URL}?${query}`;
}

/**
 * Starts a sign-in for a website. Keep `state` and `codeVerifier` in the user's session, send the browser to `url`, and
 * give the code that comes back to fetchUserToken.
 */
export async function createWebSignIn(settings: { clientId: string; callbackUrl: string }): Promise<{ url: string; state: string; codeVerifier: string }> {
  const { clientId, callbackUrl } = settings;
  if (!hasText(clientId) || !hasText(callbackUrl)) throw new SplitwiseInputError('badSetting', 'clientId and callbackUrl must not be blank');
  const state = randomSecret();
  const codeVerifier = randomSecret();
  return { url: authorizeUrlOf({ clientId, callbackUrl, state, codeChallenge: await codeChallengeOf(codeVerifier) }), state, codeVerifier };
}
