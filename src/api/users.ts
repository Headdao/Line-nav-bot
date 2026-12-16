/**
 * users/{id} 第一次由 LIFF 建立時要補的欄位（SPEC §2.4）。純函式，Firestore 讀寫在 webhook/server.ts。
 */
import type { VerifiedUser } from './auth.js';

/** 短碼用的字元：去掉容易看錯的 0、O、1、I、L。 */
export const SHORT_ID_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** 6 碼英數短碼，用於管理指令（例如「開通 7K3QXA 30」）。唯一性由呼叫端查 Firestore 確認。 */
export function makeShortId(rand: () => number = Math.random): string {
  return Array.from({ length: 6 }, () => SHORT_ID_ALPHABET[Math.floor(rand() * SHORT_ID_ALPHABET.length)]).join('');
}

export interface ExistingUser {
  exists: boolean;
  displayName?: string;
  shortId?: string;
}

/**
 * 要寫進 users/{id} 的欄位；不用寫時回傳 undefined。
 * - 沒有 displayName、而這次 token 有名字：補上（已有的不覆寫）
 * - 沒有 shortId：需要產生一個（needsShortId），已有的永遠不改
 * - 新建的文件加 createdAt
 */
export function userPatch(cur: ExistingUser, u: VerifiedUser, nowIso: string): { fields: Record<string, string>; needsShortId: boolean } | undefined {
  const fields: Record<string, string> = {};
  if (u.name && !cur.displayName) fields.displayName = u.name;
  if (!cur.exists) fields.createdAt = nowIso;
  const needsShortId = !cur.shortId;
  return Object.keys(fields).length || needsShortId ? { fields, needsShortId } : undefined;
}
