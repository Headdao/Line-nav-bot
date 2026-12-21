import type { NavHistory } from './history.js';
import type { DistHistory } from './dists.js';
import type { NavPoint } from './types.js';
import { rangeStart, trendSeries, type TrendRange } from './trend.js';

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
  const asOf = h.dates.at(-1)!;
  for (const { period, range } of TREND_CHECK_PERIODS) {
    const want = official[period];
    const i = rangeStart(h, range);
    if (want === undefined || i === undefined) continue;
    const got = trendSeries(h, d, i).at(-1)!;
    const gap = want - got.withDist;
    if (Math.abs(gap) <= TREND_CHECK_TOLERANCE) continue;
    out.push({ code, period, ours: Math.round(got.withDist * 100) / 100, official: want, asOf });
  }
  return out;
}

/**
 * 一個代號的核對。官網績效頁沒有資料日期（asOf 是抓取當時的淨值日），也可能晚一天才更新，
 * 所以用 asOf 那天和前一個淨值日各算一次，兩次都對不上才算不符。回傳 asOf 那天的差異；對得上回傳 []。
 */
export function checkTrend(
  code: string,
  h: NavHistory | undefined,
  d: DistHistory | undefined,
  official: Record<string, number> | undefined,
  asOf: string,
): TrendMismatch[] {
  if (!h?.dates.length || !official || !asOf) return [];
  let end = -1;
  for (let k = 0; k < h.dates.length && h.dates[k] <= asOf; k++) end = k;
  if (end < 0) return [];
  const now = mismatchesAt(code, upTo(h, end), d, official);
  if (!now.length || end === 0) return now;
  return mismatchesAt(code, upTo(h, end - 1), d, official).length ? now : [];
}

/** 通知最多列幾筆（官網改口徑時可能 129 檔 × 2 期間全部不符，LINE 一則上限 5,000 字） */
export const TREND_NOTICE_MAX = 20;

/** 給比爾的通知文字；超過 max 筆只列前面幾筆，再加一行總數 */
export function formatTrendMismatches(list: TrendMismatch[], max = TREND_NOTICE_MAX): string {
  const lines = list.slice(0, max).map((m) => `${m.code} ${m.period}：自算 ${m.ours.toFixed(2)}%，官網 ${m.official.toFixed(2)}%（${m.asOf}）`);
  if (list.length > max) lines.push(`…等共 ${list.length} 筆（${new Set(list.map((m) => m.code)).size} 檔）`);
  return `⚠️ 績效走勢核對不符（差超過 ${TREND_CHECK_TOLERANCE} 個百分點，可能淨值或撥回紀錄有缺漏）：\n${lines.join('\n')}`;
}
