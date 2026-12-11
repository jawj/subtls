import { log } from '../presentation/log';
import { concat } from '../util/array';
import { ASN1Bytes } from '../util/asn1bytes';
import { universalTypeInteger } from './certUtils';
import cs from '../util/cryptoProxy';

export type CurveName = 'P-256' | 'P-384' | 'X25519';

export const curvesStrongestFirst: CurveName[] = ['P-384', 'X25519', 'P-256'];
export const keyArgForCurve = (curve: CurveName) => ({
  'P-256': { name: 'ECDH', namedCurve: 'P-256' },
  'P-384': { name: 'ECDH', namedCurve: 'P-384' },
  'X25519': { name: 'X25519' },
}[curve]);
export const groupCodeForCurve = (curve: CurveName) => ({ 'P-256': 0x0017, 'P-384': 0x0018, 'X25519': 0x001d }[curve]);
export const curveForGroupCode = (code: number) => ({ 0x0017: 'P-256', 0x0018: 'P-384', 0x001d: 'X25519' }[code] as CurveName | undefined);
export const privateKeyBitsForCurve = (curve: CurveName) => ({ 'P-256': 256, 'X25519': 256, 'P-384': 384 }[curve]);
export const sharedSecretBitsForCurve = (curve: CurveName) => ({ 'P-256': 256, 'X25519': 256, 'P-384': 384 }[curve]);
export const coordBytesForCurve = (curve: CurveName) => ({ 'P-256': 32, 'X25519': 32, 'P-384': 48 }[curve]);
export const isMontgomeryCurve = (curve: CurveName) => curve === 'X25519';
// NIST curves: 0x04 + x + y (uncompressed point); X25519: just the 32-byte u-coordinate (RFC 7748 §5)
export const rawPublicKeyBytesForCurve = (curve: CurveName) => isMontgomeryCurve(curve) ? coordBytesForCurve(curve) : 1 + 2 * coordBytesForCurve(curve);

export async function ecdsaVerify(
  sb: ASN1Bytes /* signature */,
  publicKey: Uint8Array<ArrayBuffer>,
  signedData: Uint8Array<ArrayBuffer>,
  namedCurve: CurveName,
  hash: 'SHA-256' | 'SHA-384'
) {
  const [endSigDer] = await sb.expectASN1Sequence();

  await sb.expectUint8(universalTypeInteger, chatty && 'integer: signature — r');
  const [endSigRBytes, sigRBytesRemaining] = await sb.expectASN1Length(chatty && 'integer');
  const sigR = await sb.readBytes(sigRBytesRemaining());
  chatty && sb.comment('signature — r');
  endSigRBytes();

  await sb.expectUint8(universalTypeInteger, chatty && 'integer: signature — s');
  const [endSigSBytes, sigSBytesRemaining] = await sb.expectASN1Length(chatty && 'integer');
  const sigS = await sb.readBytes(sigSBytesRemaining());
  chatty && sb.comment('signature — s');
  endSigSBytes();

  endSigDer();

  /*
  WebCrypto expects a 64- or 96-byte P1363 signature, which sometimes discards a leading zero on r and s that's added to indicate positive sign
  - https://crypto.stackexchange.com/questions/57731/ecdsa-signature-rs-to-asn1-der-encoding-question
  - https://crypto.stackexchange.com/questions/1795/how-can-i-convert-a-der-ecdsa-signature-to-asn-1/1797#1797
  - https://stackoverflow.com/a/65403229
  */

  const clampToLength = (x: Uint8Array<ArrayBuffer>, clampLength: number) =>
    x.length > clampLength ? x.subarray(x.length - clampLength) :  // too long? cut off leftmost bytes (msb)
      x.length < clampLength ? concat(new Uint8Array(clampLength - x.length), x) : // too short? left pad with zeroes
        x;  // right length: pass through

  const intLength = coordBytesForCurve(namedCurve);
  const signature = concat(clampToLength(sigR, intLength), clampToLength(sigS, intLength));

  const signatureKey = await cs.importKey('spki', publicKey, { name: 'ECDSA', namedCurve }, false, ['verify']);
  const certVerifyResult = await cs.verify({ name: 'ECDSA', hash }, signatureKey, signature, signedData);

  if (certVerifyResult !== true) throw new Error('ECDSA certificate verify failed');
  chatty && log(`%c✓ ECDSA signature verified (curve ${namedCurve}, hash ${hash})`, 'color: #8c8;');
}