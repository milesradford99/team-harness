// The identities for mutual TLS: each side generates a P-256 key and a self-signed certificate, and the private key
// never leaves the machine that made it (D-85).
// There is no certificate authority: the service trusts exactly the certificates that were paired, and the computer
// trusts the one it got when pairing.
// Node can read certificates but not issue them, so this writes a minimal one following X.509 (RFC 5280); it only
// encodes and never parses.
import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';

export interface Certified {
  key: string;
  cert: string;
}

const tlv = (tag: number, ...parts: Uint8Array[]): Buffer => {
  const body = Buffer.concat(parts);
  const n = body.length;
  const size = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
const seq = (...parts: Uint8Array[]) => tlv(0x30, ...parts);
const oid = (hex: string) => tlv(0x06, Buffer.from(hex, 'hex'));
/** UTCTime, which is required for dates before 2050. */
const time = (at: Date) =>
  tlv(
    0x17,
    Buffer.from(
      at
        .toISOString()
        .replace(/[-:T]|\.\d+/g, '')
        .slice(2),
    ),
  );

const COMMON_NAME = oid('550403');
const ECDSA_SHA256 = seq(oid('2a8648ce3d040302'));
const YEAR_MS = 365 * 24 * 3600_000;

/** name is only written into the certificate for people to read; what is trusted is the whole certificate. */
export function certify(name: string): Certified {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const now = Date.now();
  const serial = randomBytes(16);
  // With a few random digits, so programs checking certificates do not mix up two computers of the same name.
  const label = `${name.slice(0, 20)} ${serial.toString('hex', 12)}`;
  const who = seq(tlv(0x31, seq(COMMON_NAME, tlv(0x0c, Buffer.from(label)))));
  // The serial number is positive, so its highest bit must not be 1.
  serial[0] = ((serial[0] as number) & 0x7f) | 0x40;
  const body = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, serial),
    ECDSA_SHA256,
    who,
    // The clocks of the two sides may differ a little.
    seq(time(new Date(now - 24 * 3600_000)), time(new Date(now + 20 * YEAR_MS))),
    who,
    publicKey.export({ type: 'spki', format: 'der' }),
  );
  const signature = sign('sha256', body, privateKey);
  const der = seq(body, ECDSA_SHA256, tlv(0x03, Buffer.from([0]), signature));
  const lines = der.toString('base64').match(/.{1,64}/g) ?? [];
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert: `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`,
  };
}

/** The fingerprint of a certificate. Throws if it is not one. */
export const fingerprint = (cert: string) => new X509Certificate(cert).fingerprint256;

/** The SHA-256 of the public key, written the way curl's --pinnedpubkey expects. */
export const keyPin = (cert: string) =>
  createHash('sha256')
    .update(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64');

/**
 * The 6-digit number shown by the computer and in Feishu when pairing, calculated from the one-time token and the
 * certificates of both sides.
 * If they match, what is waiting to be confirmed in Feishu is the computer in front of you.
 */
export function pairingNumber(code: string, server: string, computer: string): string {
  const h = createHash('sha256').update([code, fingerprint(server), fingerprint(computer)].join('\n'));
  return String(h.digest().readUInt32BE(0) % 1_000_000).padStart(6, '0');
}
