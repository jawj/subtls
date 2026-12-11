import { concat, equal } from '../util/array';
import { Bytes } from '../util/bytes';
import { hexFromU8 } from '../util/hex';
import { cipherForCode } from './aesgcm';
import { coordBytesForCurve, curveForGroupCode, isMontgomeryCurve, rawPublicKeyBytesForCurve, type CurveName } from './ecdsa';

export default async function parseServerHello(h: Bytes, sessionId: Uint8Array) {
  let keyExchangeCurve: CurveName | undefined;
  let serverPublicKey;
  let tlsVersionSpecified;

  await h.expectUint8(0x02, chatty && 'handshake type: server hello');
  const [endServerHello] = await h.expectLengthUint24(chatty && 'server hello');

  await h.expectUint16(0x0303, chatty && 'TLS version 1.2 (middlebox compatibility)');
  const serverRandom = await h.readBytes(32);
  if (equal(serverRandom, [
    // SHA-256 of "HelloRetryRequest", https://datatracker.ietf.org/doc/html/rfc8446#page-32
    // see also: echo -n "HelloRetryRequest" | openssl dgst -sha256 -hex
    0xcf, 0x21, 0xad, 0x74, 0xe5, 0x9a, 0x61, 0x11,
    0xbe, 0x1d, 0x8c, 0x02, 0x1e, 0x65, 0xb8, 0x91,
    0xc2, 0xa2, 0x11, 0x16, 0x7a, 0xbb, 0x8c, 0x5e,
    0x07, 0x9e, 0x09, 0xe2, 0xc8, 0xa8, 0x33, 0x9c
  ])) throw new Error('Unexpected HelloRetryRequest');
  chatty && h.comment('server random — [not SHA256("HelloRetryRequest")](https://datatracker.ietf.org/doc/html/rfc8446#section-4.1.3)');

  await h.expectUint8(sessionId.length, chatty && 'session ID length (matches client session ID)');
  await h.expectBytes(sessionId, chatty && 'session ID (matches client session ID)');

  const cipherCode = await h.readUint16();
  const cipher = cipherForCode(cipherCode);
  if (!cipher) throw new Error(`Unsupported cipher 0x${hexFromU8([cipherCode >>> 8])}${hexFromU8([cipherCode & 0xff])}`);
  chatty && h.comment(`cipher: ${cipher}`);

  await h.expectUint8(0x00, chatty && 'no compression');

  const [endExtensions, extensionsRemaining] = await h.expectLengthUint16(chatty && 'extensions');
  while (extensionsRemaining() > 0) {
    const extensionType = await h.readUint16(chatty && 'extension type:');
    const extensionTypeName = {
      0x002b: 'TLS version',
      0x0033: 'key share',
    }[extensionType] ?? 'unknown';
    chatty && h.comment(extensionTypeName);

    const [endExtension] = await h.expectLengthUint16(chatty && 'extension');

    switch (extensionType) {
      case 0x002b:
        await h.expectUint16(0x0304, chatty && 'TLS version: 1.3');
        tlsVersionSpecified = true;
        break;

      case 0x0033: {
        const curveCode = await h.readUint16();
        keyExchangeCurve = curveForGroupCode(curveCode);
        if (!keyExchangeCurve) throw new Error(`Unknown curve in key exchange: 0x${hexFromU8([curveCode >>> 8])}${hexFromU8([curveCode & 0xff])}`);
        chatty && h.comment(`key share type: ${keyExchangeCurve}`);

        const keyCoordLength = coordBytesForCurve(keyExchangeCurve);
        const keyShareExpectedLength = rawPublicKeyBytesForCurve(keyExchangeCurve);

        const [endKeyShare, keyShareRemaining] = await h.expectLengthUint16('key share');
        const keyShareLength = keyShareRemaining();
        if (keyShareLength !== keyShareExpectedLength) throw new Error(`Expected ${keyShareExpectedLength} bytes of key share, but got ${keyShareLength}`);
        if (isMontgomeryCurve(keyExchangeCurve)) {
          serverPublicKey = await h.readBytes(keyShareLength);
          chatty && h.comment('u coordinate ([RFC 8446 §4.2.8.2](https://datatracker.ietf.org/doc/html/rfc8446#section-4.2.8.2) and [RFC 7748 §5](https://datatracker.ietf.org/doc/html/rfc7748#section-5))');
        } else if (chatty) {
          await h.expectUint8(4, 'legacy point format: always 4, which means uncompressed ([RFC 8446 §4.2.8.2](https://datatracker.ietf.org/doc/html/rfc8446#section-4.2.8.2) and [RFC 8422 §5.4.1](https://datatracker.ietf.org/doc/html/rfc8422#section-5.4.1))');
          const x = await h.readBytes(keyCoordLength);
          h.comment('x coordinate');
          const y = await h.readBytes(keyCoordLength);
          h.comment('y coordinate');
          serverPublicKey = concat([4], x, y);
        } else {
          serverPublicKey = await h.readBytes(keyShareLength);
        }
        // TODO: will SubtleCrypto validate this for us when deriving the shared secret, or must we do it?
        // https://datatracker.ietf.org/doc/html/rfc8446#section-4.2.8.2
        // + e.g. https://neilmadden.blog/2017/05/17/so-how-do-you-validate-nist-ecdh-public-keys/
        endKeyShare();
        break;
      }

      default:
        throw new Error(`Unexpected extension 0x${hexFromU8([extensionType])}`);
    }
    endExtension();
  }

  endExtensions();
  endServerHello();

  if (tlsVersionSpecified !== true) throw new Error('No TLS version provided');
  if (serverPublicKey === undefined || keyExchangeCurve === undefined) throw new Error('No key provided');

  return { cipher, keyExchangeCurve, serverPublicKey };
}