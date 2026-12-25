// Written out by hand because React Native's built-in helpers for these are missing or incomplete.

const BASE64_URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Base64url without padding (RFC 4648 section 5). */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let text = '';
  for (let start = 0; start < bytes.length; start += 3) {
    const byteCount = Math.min(3, bytes.length - start);
    const chunk = ((bytes[start] ?? 0) << 16) | ((bytes[start + 1] ?? 0) << 8) | (bytes[start + 2] ?? 0);
    for (let index = 0; index <= byteCount; index += 1) text += BASE64_URL_ALPHABET[(chunk >> (18 - 6 * index)) & 63];
  }
  return text;
}

export function base64ToBase64Url(base64: string): string {
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Leaves out values that are undefined. */
export function toQueryString(values: Record<string, string | number | undefined>): string {
  return Object.entries(values)
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join('&');
}

/** The query values of any link, including custom app schemes. A value that cannot be decoded is left out. */
export function readQueryValues(link: string): Map<string, string> {
  const values = new Map<string, string>();
  const query = (link.split('#')[0] ?? '').split('?').slice(1).join('?');
  for (const pair of query.split('&')) {
    const [name = '', ...valueParts] = pair.split('=');
    try {
      if (name) values.set(decodeURIComponent(name), decodeURIComponent(valueParts.join('=').replace(/\+/g, ' ')));
    } catch {
      continue;
    }
  }
  return values;
}
