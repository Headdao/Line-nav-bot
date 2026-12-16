/**
 * 到價提醒（計畫 PR 13、SPEC §2.5、§3.6）。純函式：評估、設定、格式化；Firestore 讀寫在 job／webhook。
 *
 * - 只做淨值高於（navAbove）／低於（navBelow）；撥回率變動、新標的留到上線後視需求再做（比爾 12/16）。
 * - 觸發條件含等於：淨值 ≥ 高於門檻、≤ 低於門檻。
 * - 觸發後 armed = false；淨值回到門檻另一側（嚴格高於／低於門檻）才重新 armed = true。
 *   所以連跌 5 天只提醒一次，反彈過門檻後再跌破才會再提醒。
 * - 每條提醒對同一個淨值日期只評估一次（checkedDate），速報重跑、同一天多次執行都不會重複判斷。
 * - 不推播：命中的紀錄寫進 alertHits/{userId}，打「淨值」或開 LIFF 時才顯示。
 */
import { navNumber } from './history.js';

export type AlertType = 'navAbove' | 'navBelow';

export interface Alert {
  /** `${code}:${type}`，同一檔同一種只有一條 */
  id: string;
  type: AlertType;
  /** 同組合併列示時存組頭（例如 DMA118，不存 DMA119），同一檔不會有兩條 */
  code: string;
  threshold: number;
  armed: boolean;
  /** 上次觸發時的淨值日期 */
  lastTriggeredDate?: string;
  /** 已評估過的淨值日期 */
  checkedDate?: string;
}

export interface AlertHit {
  /** `${alertId}@${navDate}` */
  id: string;
  alertId: string;
  type: AlertType;
  code: string;
  threshold: number;
  nav: number;
  navDate: string;
}

/** 每人最多幾條（SPEC §3.6） */
export const MAX_ALERTS = 20;
/** alertHits 最多保留幾筆，最舊的先丟 */
export const MAX_HITS = 50;

export const alertId = (code: string, type: AlertType) => `${code}:${type}`;

const met = (type: AlertType, nav: number, threshold: number) => (type === 'navAbove' ? nav >= threshold : nav <= threshold);
/** 回到門檻另一側（不含等於），才重新啟用 */
const rearm = (type: AlertType, nav: number, threshold: number) => (type === 'navAbove' ? nav < threshold : nav > threshold);

/**
 * 用最新淨值評估一個人的提醒。navs：代號 → { nav: 字串, date }（snapshots/latest.funds）。
 * 回傳新的提醒清單與這次命中的紀錄；沒有任何變化時 changed = false，呼叫端可以不寫回。
 */
export function evaluateAlerts(items: Alert[], navs: Record<string, { nav: string; date: string } | undefined>) {
  const hits: AlertHit[] = [];
  let changed = false;
  const next = items.map((a) => {
    const p = navs[a.code];
    // 空白、0、負數、無法解析都略過（不當成淨值 0 觸發）；千分位照常解析
    const nav = p ? navNumber(p.nav) : undefined;
    if (!p || nav === undefined || a.checkedDate === p.date) return a;
    changed = true;
    const out: Alert = { ...a, checkedDate: p.date };
    if (a.armed && met(a.type, nav, a.threshold)) {
      out.armed = false;
      out.lastTriggeredDate = p.date;
      hits.push({ id: `${a.id}@${p.date}`, alertId: a.id, type: a.type, code: a.code, threshold: a.threshold, nav, navDate: p.date });
    } else if (!a.armed && rearm(a.type, nav, a.threshold)) {
      out.armed = true;
    }
    return out;
  });
  return { items: next, hits, changed };
}

/** 新命中併進未讀紀錄：同一個 id 不重複，超過上限丟最舊的。 */
export function mergeHits(cur: AlertHit[], add: AlertHit[]): AlertHit[] {
  const seen = new Set(cur.map((h) => h.id));
  return [...cur, ...add.filter((h) => !seen.has(h.id))].slice(-MAX_HITS);
}

/** 清除已顯示的紀錄（只刪指定 id，顯示之後才新增的保留）。 */
export const removeHits = (cur: AlertHit[], ids: string[]) => cur.filter((h) => !ids.includes(h.id));

/** 門檻：正數、最多 4 位小數（淨值頁也是 2–4 位）。null = 取消這種提醒。 */
export function parseThreshold(v: unknown): number | null | undefined {
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v >= 1e6) return undefined;
  if (Math.abs(Math.round(v * 1e4) - v * 1e4) > 1e-6) return undefined;
  return v;
}

export interface AlertSetting {
  above: number | null;
  below: number | null;
}

/**
 * 設定某一檔的高於／低於門檻（LIFF 單檔頁「儲存提醒」）。
 * - 門檻沒變：保留原本的 armed、觸發紀錄（不會因為重新儲存就再提醒一次）。
 * - 新設或改門檻：armed = true、清掉 checkedDate，下一次淨值更新就評估。
 * - null：刪除那一條。
 */
export function setAlerts(items: Alert[], code: string, s: AlertSetting): Alert[] {
  const keep = items.filter((a) => a.code !== code);
  const make = (type: AlertType, threshold: number | null): Alert[] => {
    if (threshold == null) return [];
    const cur = items.find((a) => a.id === alertId(code, type));
    if (cur && cur.threshold === threshold) return [cur];
    return [{ id: alertId(code, type), type, code, threshold, armed: true }];
  };
  return [...keep, ...make('navAbove', s.above), ...make('navBelow', s.below)];
}

/** 一檔目前的設定（LIFF 顯示用）。 */
export function settingOf(items: Alert[], code: string): AlertSetting {
  return {
    above: items.find((a) => a.id === alertId(code, 'navAbove'))?.threshold ?? null,
    below: items.find((a) => a.id === alertId(code, 'navBelow'))?.threshold ?? null,
  };
}

/** 一則提醒的完整句子，聊天室和 LIFF 共用。name 例如「摩根-豐收富利PLUS(DMA114/115)」。 */
export function hitSentence(h: AlertHit, name: string): string {
  return `${name} ${h.navDate} 淨值 ${fmt(h.nav)}，${h.type === 'navAbove' ? '高於' : '低於'}你設的 ${fmt(h.threshold)}。`;
}

/** 數字照原本的位數顯示，不補零也不四捨五入成科學記號 */
const fmt = (n: number) => String(+n.toFixed(4));

/** 「淨值」回覆前多送的那一則（SPEC §3.6：不含連結）。 */
export function hitsMessage(hits: AlertHit[], nameOf: (code: string) => string): string {
  return ['🔔 到價提醒', ...hits.map((h) => hitSentence(h, nameOf(h.code))), '', '提醒不會主動推播；淨值回到門檻另一側後，才會再次提醒。'].join('\n');
}
