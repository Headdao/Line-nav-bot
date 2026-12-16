import type { NavPoint } from './types.js';

/**
 * 每檔的每日淨值（SPEC §2.3）。Firestore 不支援巢狀陣列，用平行陣列：dates 遞增，navs 同位置。
 * 從上線日起全部保留、永不刪除。
 */
export interface NavHistory {
  /** YYYY/MM/DD，遞增 */
  dates: string[];
  navs: number[];
}

/** 淨值字串轉數字：去千分位；不是有效數字時回傳 undefined（NaN 不寫）。 */
export function navNumber(nav: string): number | undefined {
  const n = Number(nav.replace(/,/g, '').trim());
  return nav.trim() && Number.isFinite(n) ? n : undefined;
}

/**
 * 把一筆淨值併進歷史，回傳新的歷史；沒有變化時回傳 undefined（不必寫入）。
 * - 日期比最後一筆新：追加
 * - 同一日期、淨值不同：視為官網更正，覆寫該筆
 * - 日期比最後一筆舊而且還沒有：照日期插入（承接 v1 的 navs/{date} 時會用到）
 */
export function mergeHistory(h: NavHistory | undefined, p: NavPoint): NavHistory | undefined {
  const nav = navNumber(p.nav);
  if (nav === undefined || !/^\d{4}\/\d{2}\/\d{2}$/.test(p.date)) return undefined;
  const dates = [...(h?.dates ?? [])];
  const navs = [...(h?.navs ?? [])];
  const i = dates.findIndex((d) => d >= p.date);
  if (i === -1) {
    dates.push(p.date);
    navs.push(nav);
  } else if (dates[i] === p.date) {
    if (navs[i] === nav) return undefined;
    navs[i] = nav;
  } else {
    dates.splice(i, 0, p.date);
    navs.splice(i, 0, nav);
  }
  return { dates, navs };
}

/** 依序併入多筆；有任何變化才回傳。 */
export function mergeHistoryAll(h: NavHistory | undefined, points: NavPoint[]): NavHistory | undefined {
  let cur = h;
  let changed = false;
  for (const p of points) {
    const next = mergeHistory(cur, p);
    if (next) {
      cur = next;
      changed = true;
    }
  }
  return changed ? cur : undefined;
}
