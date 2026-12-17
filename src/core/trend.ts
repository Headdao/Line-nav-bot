import type { NavHistory } from './history.js';
import type { DistHistory } from './dists.js';

/**
 * 績效走勢計算（SPEC-v2 §3.14.3），與官網績效頁同口徑：
 *   含撥回 =（期末淨值 − 期初淨值 ＋ 期間累計每單位撥回金額）÷ 期初淨值
 *   不含撥回 =（期末淨值 − 期初淨值）÷ 期初淨值
 * 不做再投資複利。撥回計入：基準日在期初之後（不含）、該點之前（含）。日期一律 YYYY/MM/DD。
 */

export type TrendRange = 'ytd' | '3m' | '6m' | '1y' | '2y' | 'all';
export const TREND_RANGES: { id: TrendRange; label: string; months: number }[] = [
  { id: 'ytd', label: '今年', months: -1 },
  { id: '3m', label: '3 個月', months: 3 },
  { id: '6m', label: '6 個月', months: 6 },
  { id: '1y', label: '1 年', months: 12 },
  { id: '2y', label: '2 年', months: 24 },
  { id: 'all', label: '成立', months: 0 },
];

/** 年月相減、日不變；目標月份沒有那一天時退回該月月底（2026/08/31 − 6 個月 = 2026/02/28） */
export function minusMonths(date: string, months: number): string {
  const [y0, m0, d] = date.split('/').map(Number);
  let y = y0;
  let m = m0 - months;
  while (m < 1) {
    m += 12;
    y--;
  }
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}/${String(m).padStart(2, '0')}/${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** 區間期初在淨值紀錄裡的位置；淨值紀錄沒涵蓋到該區間（例如成立未滿 2 年、今年才成立）回傳 undefined */
export function rangeStart(h: NavHistory, range: TrendRange): number | undefined {
  const n = h.dates.length;
  if (!n) return undefined;
  const end = h.dates[n - 1];
  const r = TREND_RANGES.find((x) => x.id === range)!;
  if (r.months === 0) return 0;
  if (r.months < 0) {
    // 今年：去年最後一個淨值日
    const jan1 = `${end.slice(0, 4)}/01/01`;
    let i = -1;
    for (let k = 0; k < n && h.dates[k] < jan1; k++) i = k;
    return i >= 0 ? i : undefined;
  }
  const from = minusMonths(end, r.months);
  if (h.dates[0] > from) return undefined;
  const i = h.dates.findIndex((d) => d >= from);
  return i >= 0 ? i : undefined;
}

export interface TrendPoint {
  date: string;
  nav: number;
  /** 含撥回報酬（%） */
  withDist: number;
  /** 不含撥回報酬（%） */
  withoutDist: number;
  /** 期初到這一天累計的每單位撥回金額 */
  cumDist: number;
}

/** 從第 start 筆起每一天的含／不含撥回報酬 */
export function trendSeries(h: NavHistory, d: DistHistory | undefined, start: number): TrendPoint[] {
  const s = h.navs[start];
  const s0 = h.dates[start];
  const bases = d?.baseDates ?? [];
  let j = bases.findIndex((b) => b > s0);
  if (j < 0) j = bases.length;
  let cum = 0;
  const out: TrendPoint[] = [];
  for (let k = start; k < h.dates.length; k++) {
    while (j < bases.length && bases[j] <= h.dates[k]) cum += d!.amounts[j++];
    const nav = h.navs[k];
    out.push({ date: h.dates[k], nav, withDist: ((nav - s + cum) / s) * 100, withoutDist: ((nav - s) / s) * 100, cumDist: cum });
  }
  return out;
}

/** 區間結束日（最新淨值日）的含／不含撥回報酬；沒有該區間回傳 undefined */
export function periodReturn(h: NavHistory, d: DistHistory | undefined, range: TrendRange): TrendPoint | undefined {
  const i = rangeStart(h, range);
  return i === undefined ? undefined : trendSeries(h, d, i).at(-1);
}
