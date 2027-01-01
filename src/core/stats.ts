/**
 * 使用統計：把好友輸入的文字歸類成指令，並組出給管理者看的「統計」回覆。
 * 這裡只放純函式；讀寫 Firestore 在 webhook/stats-store.ts。
 */
import { taipeiNow } from './calendar.js';

/** 指令代號（存進 Firestore 用英文鍵）與顯示名稱。順序即統計表的順序。 */
export const COMMANDS = {
  nav: '淨值',
  sub: '訂閱',
  product: '商品',
  link: '連結',
  mine: '我的標的',
  unsub: '取消訂閱',
  query: '查代號',
  place: '放在',
  help: '說明',
  liff: 'LIFF 開啟',
  other: '其他',
} as const;
export type Command = keyof typeof COMMANDS;

export const OTHER_MAX_LEN = 20;
export const OTHER_MAX_KEYS = 200;
export const OTHER_OVERFLOW_KEY = '(其他)';

/** LIFF 內部頁面固定白名單（顯示順序即統計表順序）。 */
export const LIFF_PAGES = {
  mine: '我的標的',
  search: '搜尋訂閱',
  focus: '聚焦標的',
  fund: '單檔頁',
  share: '分享圖卡',
  help: '說明',
} as const;
export type LiffPage = keyof typeof LIFF_PAGES;
export const isLiffPage = (v: unknown): v is LiffPage => typeof v === 'string' && Object.prototype.hasOwnProperty.call(LIFF_PAGES, v);

/** 一天的統計（Firestore stats/{YYYY-MM-DD}）。 */
export interface DayStats {
  /** 各指令次數 */
  counts?: Partial<Record<Command, number>>;
  /** 每位好友各指令次數 */
  users?: Record<string, Partial<Record<Command, number>>>;
  /** 「其他」匿名輸入彙總次數（不綁 userId，鍵名經 normalizeOtherText 清理） */
  otherTexts?: Record<string, number>;
  /** LIFF 各頁面瀏覽次數（與 counts/users 分離，不影響既有查詢排行） */
  liffPages?: Partial<Record<LiffPage, number>>;
  /** 每位好友瀏覽各 LIFF 頁面的次數 */
  liffPageUsers?: Record<string, Partial<Record<LiffPage, number>>>;
  /** 分享圖卡成功傳送次數（LINE 回報已送出才算；一次傳給多人仍算 1 次） */
  shareSent?: number;
  /** 每位好友成功傳送圖卡的次數 */
  shareSentUsers?: Record<string, number>;
  /** 當天加好友／封鎖次數 */
  follows?: number;
  unfollows?: number;
}

/**
 * 清理「其他」輸入以作為 Firestore 匿名計數鍵名：
 * 全形數字轉半形、移除控制字元與易衝突字元（./~*[]）、遮罩連續 4 位以上數字（含連字號／空白分隔）為 #、避開 __...__ 保留鍵名、壓縮空白並截斷至 20 字。
 */
export function normalizeOtherText(input: string): string | undefined {
  const s = input
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[./~*[\]]/g, ' ')
    .replace(/\d+(?:[-－–—\s]+\d+)+/g, (m) => (m.replace(/\D/g, '').length >= 4 ? '#' : m))
    .replace(/\d{4,}/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return undefined;
  const safe = /^__.*__$/.test(s) ? s.replace(/^_+|_+$/g, '').trim() : s;
  if (!safe) return undefined;
  return Array.from(safe).slice(0, OTHER_MAX_LEN).join('').trim() || undefined;
}

/** 決定「其他」計數要寫入哪個鍵：超過每日上限的新鍵統一歸入「(其他)」。 */
export function resolveOtherKey(existingKeys: string[], key: string, maxKeys = OTHER_MAX_KEYS): string {
  if (existingKeys.includes(key)) return key;
  return existingKeys.length >= maxKeys ? OTHER_OVERFLOW_KEY : key;
}

/** 把一則文字歸類成指令；「統計」本身不記錄，回傳 undefined。 */
export function classifyText(input: string): Command | undefined {
  const msg = input.trim();
  if (/^統計(\s*\d+)?$/.test(msg)) return undefined;
  if (msg === '淨值') return 'nav';
  if (msg === '我的標的') return 'mine';
  if (/^(說明|help|\?|？)$/i.test(msg)) return 'help';
  if (/^取消訂閱/.test(msg)) return 'unsub';
  if (/^訂閱/.test(msg)) return 'sub';
  if (/^放在/.test(msg)) return 'place';
  if (/^商品/.test(msg)) return 'product';
  if (/^連結/.test(msg)) return 'link';
  if (/^[\sDMAdma\d,，、/]+$/.test(msg) && /dma\s*\d/i.test(msg)) return 'query';
  return 'other';
}

/** 按鈕（postback）歸類：加入→訂閱，移除→取消訂閱，選商品→放在，查→查代號。 */
export function classifyPostback(data: string): Command | undefined {
  const action = data.split(':')[0];
  if (action === 'sub') return 'sub';
  if (action === 'unsub' || action === 'unseries') return 'unsub';
  if (action === 'place') return 'place';
  if (action === 'nav') return 'query';
  return undefined;
}

/** 「統計」「統計 30」→ 天數（1–90，預設 7）；不是統計指令回傳 undefined。 */
export function parseStatsCommand(input: string): number | undefined {
  const m = input.trim().match(/^統計\s*(\d+)?$/);
  if (!m) return undefined;
  const n = m[1] ? Number(m[1]) : 7;
  return Math.min(Math.max(n, 1), 90);
}

/** 台北時間今天往回 days 天的日期（舊→新）。 */
export function statsDates(days: number, now = new Date()): string[] {
  const today = taipeiNow(now).date;
  const base = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: days }, (_, i) => new Date(base - (days - 1 - i) * 86400_000).toISOString().slice(0, 10));
}

export interface StatsInput {
  days: number;
  /** 日期（舊→新）與對應的統計；沒有資料的日子為 undefined */
  dates: string[];
  docs: (DayStats | undefined)[];
  /** LINE 官方帳號好友數（取不到為 undefined） */
  followers?: number;
  /** 最常被訂閱的標的：名稱與訂閱人數，已排序 */
  topSubs: { name: string; count: number }[];
  /** userId → 顯示名稱 */
  names: Record<string, string>;
  adminUserId?: string;
  /** 排行最多列幾人 */
  rankLimit?: number;
}

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const short = (id: string) => `…${id.slice(-4)}`;

/** 組出統計回覆文字。 */
export function formatStats(s: StatsInput): string {
  const totals: Partial<Record<Command, number>> = {};
  const people: Partial<Record<Command, Set<string>>> = {};
  const perUser = new Map<string, Partial<Record<Command, number>>>();
  const otherCounts = new Map<string, number>();
  const pageTotals: Partial<Record<LiffPage, number>> = {};
  const pagePeople: Partial<Record<LiffPage, Set<string>>> = {};
  let shareSent = 0;
  const shareSentPeople = new Set<string>();
  let follows = 0;
  let unfollows = 0;
  for (const d of s.docs) {
    if (!d) continue;
    follows += d.follows ?? 0;
    unfollows += d.unfollows ?? 0;
    for (const [c, n] of Object.entries(d.counts ?? {}) as [Command, number][]) totals[c] = (totals[c] ?? 0) + n;
    for (const [t, n] of Object.entries(d.otherTexts ?? {})) otherCounts.set(t, (otherCounts.get(t) ?? 0) + n);
    for (const [p, n] of Object.entries(d.liffPages ?? {}) as [LiffPage, number][]) pageTotals[p] = (pageTotals[p] ?? 0) + n;
    shareSent += d.shareSent ?? 0;
    for (const [u, n] of Object.entries(d.shareSentUsers ?? {})) if (n > 0) shareSentPeople.add(u);
    for (const [u, ps] of Object.entries(d.liffPageUsers ?? {})) {
      for (const [p, n] of Object.entries(ps) as [LiffPage, number][]) {
        if (n > 0) (pagePeople[p] ??= new Set()).add(u);
      }
    }
    for (const [u, cs] of Object.entries(d.users ?? {})) {
      const acc = perUser.get(u) ?? {};
      for (const [c, n] of Object.entries(cs) as [Command, number][]) {
        acc[c] = (acc[c] ?? 0) + n;
        (people[c] ??= new Set()).add(u);
      }
      perUser.set(u, acc);
    }
  }
  const today = s.docs.at(-1);
  const todayNav = today?.counts?.nav ?? 0;
  const todayNavUsers = Object.values(today?.users ?? {}).filter((c) => (c.nav ?? 0) > 0).length;
  const net = follows - unfollows;

  const lines = [
    `📊 使用統計（近 ${s.days} 天）`,
    `${md(s.dates[0])}–${md(s.dates.at(-1)!)}`,
    '',
    `好友數：${s.followers ?? '—'}（這段期間 ${net >= 0 ? '+' : ''}${net}）`,
    `查詢人數：${perUser.size} 人`,
    '',
    '各指令（次數／人數）',
    ...(['nav', 'sub', 'product', 'link', 'mine'] as Command[]).map(
      (c) => `${COMMANDS[c]}：${totals[c] ?? 0} 次／${people[c]?.size ?? 0} 人`,
    ),
    ...(['unsub', 'query', 'place', 'help', 'other'] as Command[])
      .filter((c) => totals[c])
      .map((c) => `${COMMANDS[c]}：${totals[c]} 次／${people[c]?.size ?? 0} 人`),
    // LIFF 開啟一律列出（0 次也列），看 Rich Menu 測試有沒有人用
    `${COMMANDS.liff}：${totals.liff ?? 0} 次／${people.liff?.size ?? 0} 人`,
    ...(() => {
      const pageLines = (Object.keys(LIFF_PAGES) as LiffPage[])
        .filter((p) => (pageTotals[p] ?? 0) > 0)
        .map((p) => `${LIFF_PAGES[p]}：${pageTotals[p]} 次／${pagePeople[p]?.size ?? 0} 人`);
      return pageLines.length ? ['', 'LIFF 頁面（次數／人數）', ...pageLines] : [];
    })(),
    ...(shareSent ? ['', `圖卡成功傳送：${shareSent} 次／${shareSentPeople.size} 人`] : []),
    '',
    `今日淨值：${todayNav} 次／${todayNavUsers} 人`,
  ];

  if (s.topSubs.length) {
    lines.push('', '⭐ 最常被訂閱', ...s.topSubs.map((t, i) => `${i + 1}. ${t.name}：${t.count} 人`));
  }

  const otherTop = [...otherCounts.entries()]
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10);
  if (otherTop.length) {
    lines.push('', '其他常見輸入（匿名）', ...otherTop.map(([t, n], i) => `${i + 1}. ${t}：${n} 次`));
  }

  const rank = [...perUser.entries()]
    .map(([u, cs]) => ({ u, cs, total: Object.values(cs).reduce((a, b) => a + (b ?? 0), 0) }))
    .sort((a, b) => b.total - a.total || a.u.localeCompare(b.u));
  const limit = s.rankLimit ?? 20;
  if (rank.length) {
    lines.push('', '👥 查詢排行');
    for (const [i, r] of rank.slice(0, limit).entries()) {
      const name = (s.names[r.u] ?? short(r.u)) + (r.u === s.adminUserId ? '（你）' : '');
      const detail = (Object.keys(COMMANDS) as Command[])
        .filter((c) => r.cs[c])
        .map((c) => `${COMMANDS[c]} ${r.cs[c]} 次`)
        .join('、');
      lines.push(`${i + 1}. ${name}：${detail}`);
    }
    if (rank.length > limit) lines.push(`…另有 ${rank.length - limit} 人`);
  } else {
    lines.push('', '這段期間還沒有人查詢。');
  }
  return lines.join('\n');
}
