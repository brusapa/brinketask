declare module 'web-push' {
  export type ContentEncoding = 'aes128gcm' | 'aesgcm';

  export interface EncryptResult {
    localPublicKey: Buffer;
    salt: string;
    cipherText: Buffer;
  }

  export interface VapidKeys {
    publicKey: string;
    privateKey: string;
  }

  export function encrypt(
    userPublicKey: string,
    userAuth: string,
    payload: string | Buffer,
    contentEncoding: ContentEncoding,
  ): EncryptResult;

  export function getVapidHeaders(
    audience: string,
    subject: string,
    publicKey: string,
    privateKey: string,
    contentEncoding: ContentEncoding,
    expiration?: number,
  ): Record<string, string>;

  export function generateVAPIDKeys(): VapidKeys;

  const webPush: {
    encrypt: typeof encrypt;
    getVapidHeaders: typeof getVapidHeaders;
    generateVAPIDKeys: typeof generateVAPIDKeys;
  };
  export default webPush;
}
