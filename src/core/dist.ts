/**
 * 當次撥回率（計畫 PR 2、SPEC §0.1）：撥回金額 ÷ 基準日淨值。
 *
 * 基準日淨值依序取自：
 * 1. 撥回公告上的淨值（官網表上就有，大多是「基準日淨值」；舊帳戶是「撥回日淨值」，照實標示 navBasis）
 * 2. history/{code} 裡基準日當天的淨值（撥回公告沒有淨值欄或空白時）
 * 3. 都沒有：baseNav、rate 不填，畫面顯示「基準日淨值待更新」，不猜數字
 */
import type { NavHistory } from './history.js';
import type { DistPage } from '../scraper/dist.js';

/** 存進 snapshots/latest.perf[code].dist（SPEC §2.1），LIFF 的 FundPerf.dist 同形 */
export interface DistInfo {
  amount: number;
  baseDate: string;
  baseNav?: number;
  /** 當次撥回率，百分比（0.4150 = 0.415%），四位小數 */
  rate?: number;
  /** baseNav 的來源：基準日淨值、撥回日淨值（官網舊帳戶的欄位）、或自己的淨值紀錄 */
  navBasis?: 'baseDate' | 'payDate' | 'history';
  currency?: string;
  frequency?: string;
  /** 成立以來實際撥回的次數；公告上金額 0（未達門檻、當月不撥回）的不算 */
  count?: number;
}

export const distRate = (amount: number, baseNav: number) => Math.round((amount / baseNav) * 100 * 1e4) / 1e4;

/** 最近一次撥回；沒有任何紀錄（例如累積型）回傳 undefined。 */
export function latestDist(page: DistPage, history?: NavHistory): DistInfo | undefined {
  const r = page.records[0];
  if (!r) return undefined;
  const info: DistInfo = { amount: r.amount, baseDate: r.baseDate, currency: page.currency, frequency: page.frequency, count: page.records.filter((x) => x.amount > 0).length };
  if (r.nav) {
    info.baseNav = r.nav;
    info.navBasis = page.navBasis ?? 'baseDate';
  } else if (history) {
    const i = history.dates.indexOf(r.baseDate);
    if (i >= 0 && history.navs[i] > 0) {
      info.baseNav = history.navs[i];
      info.navBasis = 'history';
    }
  }
  if (info.baseNav) info.rate = distRate(r.amount, info.baseNav);
  return info;
}
