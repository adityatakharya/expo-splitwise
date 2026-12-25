import { CryptoDigestAlgorithm, CryptoEncoding, digestStringAsync, getRandomBytes } from 'expo-crypto';
import { deleteItemAsync, getItemAsync, setItemAsync } from 'expo-secure-store';
import { openAuthSessionAsync } from 'expo-web-browser';

import { createSplitwiseLinkWith, type LinkPlatform, type SplitwiseLink, type SplitwiseLinkOptions } from './link.ts';

export { isSplitwiseLinkError, SplitwiseLinkError } from './errors.ts';
export type { SplitwiseLinkErrorKind } from './errors.ts';
export type { LinkResult, SplitwiseConnection, SplitwiseLink, SplitwiseLinkOptions } from './link.ts';

const expoPlatform: LinkPlatform = {
  randomBytes: getRandomBytes,
  sha256Base64: (text) => digestStringAsync(CryptoDigestAlgorithm.SHA256, text, { encoding: CryptoEncoding.BASE64 }),
  secureStorage: { get: (key) => getItemAsync(key), set: (key, value) => setItemAsync(key, value), delete: (key) => deleteItemAsync(key) },
  openAuthSession: (url, returnUrl) => openAuthSessionAsync(url, returnUrl),
};

export function createSplitwiseLink(options: SplitwiseLinkOptions): SplitwiseLink {
  return createSplitwiseLinkWith(expoPlatform, options);
}
