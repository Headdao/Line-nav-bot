import type { NavHistory } from './history.js';
import type { DistHistory } from './dists.js';
import type { NavPoint } from './types.js';
import { periodReturn, type TrendRange } from './trend.js';

/**
 * 每日核對（SPEC-v2 §3.14、計畫 r6 §7 PR T2）：用回補的淨值與撥回自己算「近一年」「今年以來」含撥回報酬，
 * 跟官網績效頁（perf.withDist）比；差超過 0.05 個百分點，代表淨值或撥回紀錄有缺漏、或官網口徑改了。
 */
export const TREND_CHECK_PERIODS: { period: string; range: TrendRange }[] = [
  { period: '一年', range: '1y' },
  { period: '今年以來', range: 'ytd' },
];
export const TREND_CHECK_TOLERANCE = 0.05;

/**
 * 走勢用的撥回清單：先用自己的；自己的是空的（某些轉投入代號），改用同組裡淨值相同、有撥回紀錄的代號。
 * 累積類淨值不同，不會借到別人的。API 與每日核對共用。
 */
export function pickDists(
  code: string,
  group: string[],
  navs: Record<string, NavPoint>,
  dists: Record<string, DistHistory | undefined>,
): DistHistory | undefined {
  const own = dists[code];
  if (own?.baseDates.length) return own;
  const nav = navs[code];
  if (!nav) return own;
  for (const c of group) {
    if (c === code || navs[c]?.date !== nav.date || navs[c]?.nav !== nav.nav) continue;
    if (dists[c]?.baseDates.length) return dists[c];
  }
  return own;
}

export interface TrendMismatch {
  code: string;
  period: string;
  /** 自己算的（%） */
  ours: number;
  /** 官網績效頁（%） */
  official: number;
  /** 比對用的淨值日 */
  asOf: string;
}

/** 把淨值紀錄截到第 end 筆（含） */
function upTo(h: NavHistory, end: number): NavHistory {
  return { dates: h.dates.slice(0, end + 1), navs: h.navs.slice(0, end + 1) };
}

function mismatchesAt(code: string, h: NavHistory, d: DistHistory | undefined, official: Record<string, number>): TrendMismatch[] {
  const out: TrendMismatch[] = [];
  for (const { period, range } of TREND_CHECK_PERIODS) {
    const want = official[period];
    const got = periodReturn(h, d, range);
    if (want === undefined || !got) continue;
    if (Math.abs(got.withDist - want) > TREND_CHECK_TOLERANCE)
      out.push({ code, period, ours: Math.round(got.withDist * 100) / 100, official: want, asOf: h.dates.at(-1)! });
  }
  return out;
}

/** 不含撥回只看淨值：這一天的自算跟官網對得上，代表官網績效頁就是這一天的資料 */
function alignedAt(h: NavHistory, officialWithout: Record<string, number>): boolean {
  let compared = 0;
  for (const { period, range } of TREND_CHECK_PERIODS) {
    const want = officialWithout[period];
    const got = periodReturn(h, undefined, range);
    if (want === undefined || !got) continue;
    compared++;
    if (Math.abs(got.withoutDist - want) > TREND_CHECK_TOLERANCE) return false;
  }
  return compared > 0;
}

/**
 * 一個代號的核對。官網績效頁沒有資料日期（asOf 是我們快照裡這檔的淨值日），兩者可能差一天：
 * 淨值在速報前抓、績效在速報後才抓，中間官網可能剛好更新；或這檔淨值那次沒抓到最新一天、沿用舊值。
 * （2026/12/21 排程：DMA003、DMA004 淨值完全相同，快照日期卻一個 12/16、一個 12/17，績效頁兩檔都是 12/17 的數字。）
 * 候選日是 asOf 和前一個淨值日。有給 officialWithout（官網不含撥回）時，先用不含撥回（只看淨值、跟撥回無關）
 * 找出官網績效頁是哪一天：兩天都對不上代表績效頁的日期不在我們的淨值紀錄裡，今天不核對（不通知，明天再比）。
 * 對得上的那天含撥回還差超過 0.05 個百分點，才是撥回紀錄有缺漏。沒給 officialWithout 時兩天都對不上才算不符。
 * 回傳 asOf 那天（或對上日期那天）的差異；對得上回傳 []。
 */
export function checkTrend(
  code: string,
  h: NavHistory | undefined,
  d: DistHistory | undefined,
  official: Record<string, number> | undefined,
  asOf: string,
  officialWithout?: Record<string, number>,
): TrendMismatch[] {
  if (!h?.dates.length || !official || !asOf) return [];
  let end = -1;
  for (let k = 0; k < h.dates.length && h.dates[k] <= asOf; k++) end = k;
  if (end < 0) return [];
  const candidates = (end > 0 ? [end, end - 1] : [end]).map((i) => upTo(h, i));
  const usable = officialWithout ? candidates.filter((c) => alignedAt(c, officialWithout)) : candidates;
  if (!usable.length) return [];
  const found = usable.map((c) => mismatchesAt(code, c, d, official));
  return found.every((f) => f.length) ? found[0] : [];
}

/** 通知最多列幾筆（官網改口徑時可能 129 檔 × 2 期間全部不符，LINE 一則上限 5,000 字） */
export const TREND_NOTICE_MAX = 20;

/** 給比爾的通知文字；超過 max 筆只列前面幾筆，再加一行總數 */
export function formatTrendMismatches(list: TrendMismatch[], max = TREND_NOTICE_MAX): string {
  const lines = list.slice(0, max).map((m) => `${m.code} ${m.period}：自算 ${m.ours.toFixed(2)}%，官網 ${m.official.toFixed(2)}%（${m.asOf}）`);
  if (list.length > max) lines.push(`…等共 ${list.length} 筆（${new Set(list.map((m) => m.code)).size} 檔）`);
  return `⚠️ 績效走勢核對不符（差超過 ${TREND_CHECK_TOLERANCE} 個百分點，可能淨值或撥回紀錄有缺漏）：\n${lines.join('\n')}`;
}
