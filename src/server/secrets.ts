import { bytesToBase64Url } from '../internal/encoding.ts';

const SECRET_BYTE_COUNT = 32;

export const randomSecret = () => bytesToBase64Url(crypto.getRandomValues(new Uint8Array(SECRET_BYTE_COUNT)));

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

export const sha256Hex = async (text: string) => Array.from(await sha256(text), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** The PKCE S256 challenge of a verifier (RFC 7636). */
export const codeChallengeOf = async (codeVerifier: string) => bytesToBase64Url(await sha256(codeVerifier));
