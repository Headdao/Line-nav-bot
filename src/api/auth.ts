/**
 * LIFF ID token 驗證（SPEC §1.1）：向 LINE 的 verify API 驗證，client_id 是 LINE Login Channel ID。
 * 驗證結果的 sub 就是 userId；不接受前端自己報的 userId。
 * 結果依 token 雜湊快取到 token 的 exp，避免每個請求都多一次對 LINE 的往返。
 */
import { createHash } from 'node:crypto';

export interface VerifiedUser {
  userId: string;
  name?: string;
  /** token 到期時間（秒） */
  exp: number;
}

const VERIFY_URL = 'https://api.line.me/oauth2/v2.1/verify';
const MAX_CACHE = 1000;

export function idTokenVerifier(channelId: string | undefined, fetchFn: typeof fetch = fetch, now = () => Date.now()) {
  const cache = new Map<string, VerifiedUser>();
  return async function verify(idToken: string | undefined): Promise<VerifiedUser | undefined> {
    if (!idToken || !channelId) return undefined;
    const key = createHash('sha256').update(idToken).digest('hex');
    const hit = cache.get(key);
    if (hit) {
      if (hit.exp * 1000 > now()) return hit;
      cache.delete(key);
    }
    const res = await fetchFn(VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id_token: idToken, client_id: channelId }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return undefined;
    const j = (await res.json()) as { sub?: string; aud?: string; name?: string; exp?: number };
    if (!j.sub || j.aud !== channelId || typeof j.exp !== 'number' || j.exp * 1000 <= now()) return undefined;
    const user: VerifiedUser = { userId: j.sub, exp: j.exp, ...(j.name ? { name: j.name } : {}) };
    // 簡單的上限：滿了就先清掉過期的，還是滿就清掉最舊的
    if (cache.size >= MAX_CACHE) {
      for (const [k, v] of cache) if (v.exp * 1000 <= now()) cache.delete(k);
      if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!);
    }
    cache.set(key, user);
    return user;
  };
}
