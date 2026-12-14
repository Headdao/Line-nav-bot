import { createHmac, timingSafeEqual } from 'node:crypto';

/** 驗證 LINE 的 X-Line-Signature（HMAC-SHA256、base64）。 */
export function verifySignature(body: string, signature: string | undefined, channelSecret: string): boolean {
  if (!signature || !channelSecret) return false;
  const expected = createHmac('sha256', channelSecret).update(body).digest();
  const given = Buffer.from(signature, 'base64');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
