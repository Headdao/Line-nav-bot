/**
 * 使用統計的 Firestore 讀寫與 LINE API 呼叫（好友數、顯示名稱）。
 *
 * 資料：stats/{YYYY-MM-DD}（台北日期）
 *   counts.{指令}: 次數
 *   users.{userId}.{指令}: 次數
 *   otherTexts.{清理後文字}: 次數（匿名彙總，不綁 userId，每日上限 200 個 key）
 *   shareSent、shareSentUsers.{userId}: 分享圖卡成功傳送次數
 *   follows / unfollows: 加好友、封鎖次數
 */
import { FieldValue, type Firestore } from '@google-cloud/firestore';
import { taipeiNow } from '../core/calendar.js';
import { formatCodes, siblings } from '../core/report.js';
import { formatStats, normalizeOtherText, resolveOtherKey, statsDates, type Command, type DayStats, type LiffPage } from '../core/stats.js';
import { displayName, type BotData } from './commands.js';

const API = 'https://api.line.me/v2/bot';

export function statsStore(db: Firestore, token: string) {
  const day = () => db.doc(`stats/${taipeiNow().date}`);

  async function lineGet(path: string): Promise<any | undefined> {
    const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    return res.ok ? res.json() : undefined;
  }

  /** 官方帳號好友數：LINE 隔天才算好，所以從昨天往前找最近一筆。 */
  async function followers(): Promise<number | undefined> {
    for (const date of statsDates(4).slice(0, 3).reverse()) {
      const r = await lineGet(`/insight/followers?date=${date.replaceAll('-', '')}`);
      if (r?.status === 'ready' && typeof r.followers === 'number') return r.followers;
    }
    return undefined;
  }

  /** 最常被訂閱的標的（月撥現／轉投入算同一檔；整個商品另計）。 */
  async function topSubs(data: BotData, limit = 5) {
    const counts = new Map<string, number>();
    const snap = await db.collection('users').get();
    for (const doc of snap.docs) {
      const codes = (doc.get('codes') as string[] | undefined) ?? [];
      const series = (doc.get('series') as string[] | undefined) ?? [];
      const keys = new Set<string>();
      for (const c of codes) {
        if (!data.catalog.funds.has(c)) continue;
        const g = siblings(data.catalog, c);
        keys.add(`${displayName(data, g[0])}(${formatCodes(g)})`);
      }
      for (const s of series) keys.add(`《${s}》整個商品`);
      for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([name, count]) => ({ name, count }));
  }

  return {
    /** 記一次指令；「其他」文字匿名彙總並受每日鍵數上限保護。失敗只寫 log，不影響回覆。 */
    async record(userId: string, cmd: Command, text?: string) {
      const ref = day();
      const key = cmd === 'other' && text ? normalizeOtherText(text) : undefined;
      if (key) {
        await db
          .runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            const existing = Object.keys((snap.data()?.otherTexts as Record<string, number> | undefined) ?? {});
            const bucket = resolveOtherKey(existing, key);
            tx.set(
              ref,
              {
                counts: { [cmd]: FieldValue.increment(1) },
                users: { [userId]: { [cmd]: FieldValue.increment(1) } },
                otherTexts: { [bucket]: FieldValue.increment(1) },
              },
              { merge: true },
            );
          })
          .catch((e) => console.error('stats record failed', e));
        return;
      }
      await ref
        .set({ counts: { [cmd]: FieldValue.increment(1) }, users: { [userId]: { [cmd]: FieldValue.increment(1) } } }, { merge: true })
        .catch((e) => console.error('stats record failed', e));
    },
    async recordFollow(follow: boolean) {
      await day()
        .set({ [follow ? 'follows' : 'unfollows']: FieldValue.increment(1) }, { merge: true })
        .catch((e) => console.error('stats follow failed', e));
    },
    /** 記一次 LIFF 頁面瀏覽（與 counts/users 分開存放）；失敗只寫 log，不影響使用。 */
    async recordPage(userId: string, page: LiffPage) {
      await day()
        .set(
          { liffPages: { [page]: FieldValue.increment(1) }, liffPageUsers: { [userId]: { [page]: FieldValue.increment(1) } } },
          { merge: true },
        )
        .catch((e) => console.error('stats page failed', e));
    },
    /** 記一次分享圖卡成功傳送；失敗只寫 log，不影響使用。 */
    async recordShareSent(userId: string) {
      await day()
        .set({ shareSent: FieldValue.increment(1), shareSentUsers: { [userId]: FieldValue.increment(1) } }, { merge: true })
        .catch((e) => console.error('stats share failed', e));
    },
    /** 組出「統計」回覆。 */
    async report(days: number, data: BotData, adminUserId: string): Promise<string> {
      const dates = statsDates(days);
      const snaps = await db.getAll(...dates.map((d) => db.doc(`stats/${d}`)));
      const docs = snaps.map((s) => (s.exists ? (s.data() as DayStats) : undefined));
      const ids = new Set(docs.flatMap((d) => Object.keys(d?.users ?? {})));
      const [count, subs, profiles] = await Promise.all([
        followers(),
        topSubs(data),
        Promise.all([...ids].map(async (id) => [id, (await lineGet(`/profile/${id}`))?.displayName] as const)),
      ]);
      const names = Object.fromEntries(profiles.filter(([, n]) => n)) as Record<string, string>;
      return formatStats({ days, dates, docs, followers: count, topSubs: subs, names, adminUserId });
    },
  };
}
