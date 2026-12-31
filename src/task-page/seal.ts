// Encryption (D-96, INV-20): the service and the page use the same code. On http pages of the internal network browsers
// only offer random numbers and not their own encryption, so this uses an implementation in plain JS.
// Every message has its own random number, and changing a single byte makes it impossible to open; about says whose
// request it is and which request an answer belongs to, so it cannot be used for anything else.
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

export const ID_BYTES = 16;
export const KEY_BYTES = 32;
const NONCE_BYTES = 24;

const bytesOf = (text: string) => new TextEncoder().encode(text);
export const random = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));

export const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
/** undefined if it is not hexadecimal for exactly n bytes. */
export function unhex(text: string, n: number): Uint8Array | undefined {
  if (text.length !== n * 2 || !/^[0-9a-f]*$/.test(text)) return undefined;
  return Uint8Array.from({ length: n }, (_, i) => Number.parseInt(text.slice(i * 2, i * 2 + 2), 16));
}

export function join(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

export function seal(key: Uint8Array, about: string, value: unknown): Uint8Array<ArrayBuffer> {
  const nonce = random(NONCE_BYTES);
  return join(nonce, xchacha20poly1305(key, nonce, bytesOf(about)).encrypt(bytesOf(JSON.stringify(value))));
}

/** Throws if it cannot be opened. */
export function open(key: Uint8Array, about: string, sealed: Uint8Array): unknown {
  const cipher = xchacha20poly1305(key, sealed.subarray(0, NONCE_BYTES), bytesOf(about));
  return JSON.parse(new TextDecoder().decode(cipher.decrypt(sealed.subarray(NONCE_BYTES))));
}

export const asked = (id: string) => `req ${id}`;
export const answered = (id: string, op: string) => `res ${id} ${op}`;
