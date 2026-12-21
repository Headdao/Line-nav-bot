/**
 * 績效走勢（LIFF-DESIGN §5.15、SPEC-v2 §3.14）。算法跟後端每日核對共用 src/core/trend.ts，
 * 前端只負責挑區間與畫圖。
 */
import { rangeStart, TREND_RANGES, trendSeries, type TrendPoint, type TrendRange } from '../../../src/core/trend';
import type { DistHistory } from '../../../src/core/dists';
import type { NavHistory } from '../../../src/core/history';
import type { FundDetail } from './types';

export { TREND_RANGES, type TrendPoint, type TrendRange };

export interface TrendData {
  h: NavHistory;
  d: DistHistory;
  /** 沒有撥回紀錄（累積型）：只畫一條「報酬率」 */
  noDist: boolean;
}

export function trendData(fund: FundDetail): TrendData | null {
  const t = fund.trend;
  if (!t || t.dates.length < 2) return null;
  const d: DistHistory = { baseDates: t.dists.map((x) => x.baseDate), payDates: t.dists.map((x) => x.payDate ?? null), amounts: t.dists.map((x) => x.amount), navs: t.dists.map(() => null) };
  return { h: { dates: t.dates, navs: t.navs }, d, noDist: t.dists.length === 0 };
}

/** 淨值紀錄涵蓋得到的區間；「成立」只在其他區間至少有一個時才算（沒回補過的代號只有上線後幾天，退回表格） */
export function availableRanges(t: TrendData | null): TrendRange[] {
  if (!t) return [];
  // 區間至少要有 2 點才畫得出線
  const fits = (id: TrendRange) => {
    const i = rangeStart(t.h, id);
    return i !== undefined && t.h.dates.length - i >= 2;
  };
  const ok = TREND_RANGES.filter((r) => r.id !== 'all' && fits(r.id)).map((r) => r.id);
  return ok.length ? [...ok, 'all'] : [];
}

/** 預設區間：1 年，沒有就挑涵蓋得到的最長區間 */
export function defaultRange(ranges: TrendRange[]): TrendRange {
  if (ranges.includes('1y')) return '1y';
  return ranges.filter((r) => r !== 'all').at(-1) ?? 'all';
}

export function seriesFor(t: TrendData, range: TrendRange): TrendPoint[] {
  const i = rangeStart(t.h, range);
  return i === undefined ? [] : trendSeries(t.h, t.d, i);
}

/** 淨值紀錄子頁：由新到舊，含與前一筆的差；有 trend 用完整的，沒有用最近 90 筆 */
export function allNavRows(fund: FundDetail) {
  const t = fund.trend;
  const list = t?.dates.length ? t.dates.map((date, i) => ({ date, nav: t.navs[i] })).reverse() : fund.history;
  return list.map((h, i) => {
    const prev = list[i + 1];
    return { date: h.date, nav: h.nav, diff: prev ? +(h.nav - prev.nav).toFixed(6) : null };
  });
}

/** SVG 圖的座標（純函式，方便測試） */
export function chartGeometry(pts: TrendPoint[], noDist: boolean, w: number, h: number, pad = 24) {
  const all = pts.flatMap((p) => (noDist ? [p.withDist] : [p.withDist, p.withoutDist])).concat([0]);
  const data = pts.flatMap((p) => (noDist ? [p.withDist] : [p.withDist, p.withoutDist]));
  const dataLo = Math.min(...data);
  const dataHi = Math.max(...data);
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  const sp = hi - lo || 1;
  lo -= sp * 0.08;
  hi += sp * 0.08;
  const n = Math.max(pts.length - 1, 1);
  const x = (k: number) => (k / n) * w;
  const y = (v: number) => pad + ((hi - v) / (hi - lo)) * (h - pad * 2);
  const line = (key: 'withDist' | 'withoutDist') => pts.map((p, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)} ${y(p[key]).toFixed(1)}`).join(' ');
  return { dataLo, dataHi, x, y, line, zero: y(0) };
}
