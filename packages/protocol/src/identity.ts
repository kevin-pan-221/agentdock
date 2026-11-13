import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';

// Device identity primitives shared by the control plane and the connector.
// Devices hold an Ed25519 private key in the OS credential store; the service stores only the public key.

export type SigningPurpose = 'pair-complete' | 'connect' | 'revoke';
const DOMAIN = 'plane-device-v1';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const publicKeyPattern = /^[A-Za-z0-9_-]{40,200}$/;
export const signaturePattern = /^[A-Za-z0-9_-]{80,100}$/;

/** Domain-separated message so a signature for one purpose can never be replayed as another. */
export function signingMessage(purpose: SigningPurpose, ...fields: string[]): Buffer {
  if (fields.some(f => f.includes('\n'))) throw Error('invalid_signing_field');
  return Buffer.from([DOMAIN, purpose, ...fields].join('\n'));
}

export function importPublicKey(spki: string): KeyObject {
  if (!publicKeyPattern.test(spki)) throw Error('invalid_public_key');
  const key = createPublicKey({ key: Buffer.from(spki, 'base64url'), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519') throw Error('invalid_public_key');
  return key;
}

/** Re-encodes a submitted key so alternate encodings of one key map to one stored value. */
export function canonicalPublicKey(spki: string): string {
  return importPublicKey(spki).export({ format: 'der', type: 'spki' }).toString('base64url');
}

function base32(bytes: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return out;
}

/** Human-comparable identity: 100 bits of SHA-256 over the raw Ed25519 key, e.g. `ABCD-EFGH-IJKL-MNOP-QRST`. */
export function deviceFingerprint(spki: string): string {
  const jwk = importPublicKey(spki).export({ format: 'jwk' });
  const digest = createHash('sha256').update(Buffer.from(jwk.x ?? '', 'base64url')).digest();
  return base32(digest).slice(0, 20).match(/.{4}/g)!.join('-');
}

export function verifyDeviceSignature(spki: string, message: Buffer, signature: string): boolean {
  if (!signaturePattern.test(signature)) return false;
  try { return verify(null, message, importPublicKey(spki), Buffer.from(signature, 'base64url')); } catch { return false; }
}
