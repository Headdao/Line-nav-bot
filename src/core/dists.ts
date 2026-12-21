import type { DistPage } from '../scraper/dist.js';

/**
 * 每檔成立以來的撥回清單（SPEC-v2 §3.14.2）：dists/{code}。
 * Firestore 不支援巢狀陣列，用平行陣列，由舊到新。日期 YYYY/MM/DD（與 history.dates 相同，可直接字串比較）。
 * 官網某期沒有淨值時存 null（Firestore 陣列不能放 undefined）。累積型是空陣列。
 */
export interface DistHistory {
  baseDates: string[];
  /** 資產撥回日（官網績效照這天計入）；舊資料沒有這欄，或官網沒列時 null，計算時用基準日的下一個淨值日代替 */
  payDates?: (string | null)[];
  amounts: number[];
  navs: (number | null)[];
}

/** 撥回公告頁（由新到舊）轉成由舊到新的平行陣列 */
export function distHistoryFromPage(page: DistPage): DistHistory {
  const recs = [...page.records].sort((a, b) => a.baseDate.localeCompare(b.baseDate));
  return {
    baseDates: recs.map((r) => r.baseDate),
    payDates: recs.map((r) => r.payDate ?? null),
    amounts: recs.map((r) => r.amount),
    navs: recs.map((r) => r.nav ?? null),
  };
}

export function sameDistHistory(a: DistHistory | undefined, b: DistHistory): boolean {
  if (!a) return false;
  const eq = <T>(x: T[] | undefined, y: T[]) => !!x && x.length === y.length && x.every((v, i) => v === y[i]);
  return eq(a.baseDates, b.baseDates) && eq(a.payDates ?? [], b.payDates ?? []) && eq(a.amounts, b.amounts) && eq(a.navs, b.navs);
}
