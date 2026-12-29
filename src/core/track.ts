import type { NavHistory } from './history.js';
import type { DistHistory } from './dists.js';
import { distEffectiveDates, minusMonths } from './trend.js';

/**
 * 由成立以來的淨值與撥回算出的長期紀錄（SPEC-v2 §3.4.1），存在 snapshots/latest.perf[code].track，單檔查詢的亮點用。
 * 只存數字，要不要寫成亮點由 highlights.ts 決定。
 */
export interface TrackRecord {
  /** 逐日滾動：每個有淨值的日子都當進場日，持有滿三年的含撥回報酬（%） */
  roll3y?: { entries: number; first: string; last: string; min: number };
  /** 到最近為止連續每個月都有撥回的月數，與這段期間累計的每單位撥回金額 */
  streak?: { months: number; total: number };
}

const HOLD_MONTHS = 36;
const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

/**
 * 出場日 = 進場滿三年當天，遇休市取下一個淨值日；報酬不做再投資複利（同官網口徑）。
 * 進場當天撥回的那筆不算：當天才進場的人領不到。
 */
export function rolling3y(h: NavHistory, d: DistHistory): TrackRecord['roll3y'] {
  const eff = distEffectiveDates(h, d);
  const pays = eff.flatMap((date, i) => (date ? [{ date, amount: d.amounts[i] }] : [])).sort((a, b) => a.date.localeCompare(b.date));
  // cum[k]：到第 k 個淨值日（含）為止累計的撥回
  const cum: number[] = [];
  let j = 0;
  let sum = 0;
  for (const date of h.dates) {
    while (j < pays.length && pays[j].date <= date) sum += pays[j++].amount;
    cum.push(sum);
  }
  let min = Infinity;
  let entries = 0;
  let i = 0;
  for (let x = 0; x < h.dates.length; x++) {
    // 第 x 天出場時，三年前（含）以前、還沒配到出場日的進場日，都在這天出場
    const from = minusMonths(h.dates[x], HOLD_MONTHS);
    for (; i < x && h.dates[i] <= from; i++) {
      min = Math.min(min, ((h.navs[x] - h.navs[i] + cum[x] - cum[i]) / h.navs[i]) * 100);
      entries++;
    }
  }
  return entries ? { entries, first: h.dates[0], last: h.dates[i - 1], min: round(min, 2) } : undefined;
}

const monthNo = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

/** 依基準日的月份算；金額 0（當月不撥回）等於中斷。最近一次撥回早於 asOf 的上個月，就不算「連續到現在」。 */
export function payoutStreak(d: DistHistory, asOf: string): TrackRecord['streak'] {
  const byMonth = new Map<number, number>();
  d.baseDates.forEach((b, i) => {
    if (d.amounts[i] > 0) byMonth.set(monthNo(b), (byMonth.get(monthNo(b)) ?? 0) + d.amounts[i]);
  });
  if (!byMonth.size) return undefined;
  const latest = Math.max(...byMonth.keys());
  if (latest < monthNo(asOf) - 1) return undefined;
  let months = 0;
  let total = 0;
  for (let m = latest; byMonth.has(m); m--) {
    months++;
    total += byMonth.get(m)!;
  }
  return { months, total: round(total, 4) };
}

export function trackRecord(h: NavHistory | undefined, d: DistHistory | undefined, asOf: string): TrackRecord | undefined {
  // 沒有撥回紀錄（頁面讀不到）跟「沒有撥回」不同：前者不算，免得少算撥回
  if (!h?.dates.length || !d || !asOf) return undefined;
  const roll3y = rolling3y(h, d);
  const streak = payoutStreak(d, asOf);
  return roll3y || streak ? { ...(roll3y ? { roll3y } : {}), ...(streak ? { streak } : {}) } : undefined;
}
