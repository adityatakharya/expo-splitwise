// The finish token travels in the return link, so a link that could open someone else's app or site would hand it over.

const PRIVATE_DEV_HOST = /^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(\.nip\.io)?$/;
const EXPO_GO_SCHEMES = ['exp:', 'exps:'];

export function isAllowedReturnUrl(returnUrl: string, rules: { allowedReturnUrls: readonly string[]; isExpoGoAllowed: boolean }): boolean {
  if (/[\s\u0000-\u001f\u007f\\#]/.test(returnUrl)) return false;
  let parsed: URL;
  try {
    parsed = new URL(returnUrl);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  const isListed = rules.allowedReturnUrls.includes(returnUrl.split('?')[0] ?? '');
  // Any project opens in the same Expo Go, so its links need the development switch as well. A public address, such as a
  // tunnel, must also be listed: only its exact address is known to be the developer's own.
  if (EXPO_GO_SCHEMES.includes(parsed.protocol)) return rules.isExpoGoAllowed && (isListed || PRIVATE_DEV_HOST.test(parsed.hostname));
  return isListed;
}
