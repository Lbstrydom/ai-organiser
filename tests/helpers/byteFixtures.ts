import * as nodeCrypto from 'node:crypto';

export const utf8Bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

export const sha256Hex = (b: Uint8Array): string => nodeCrypto.createHash('sha256').update(b).digest('hex');
