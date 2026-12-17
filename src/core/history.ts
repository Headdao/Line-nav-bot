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

/** 淨值字串轉數字：去千分位；空白、非數字、0 或負數一律回傳 undefined，不寫進紀錄（避免撥回率除以 0）。 */
export function navNumber(nav: string): number | undefined {
  const s = nav.replace(/,/g, '').trim();
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : undefined;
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

/**
 * 承接用：只補歷史裡還沒有的日期，已有的日期一律不動（那可能是後來官網更正過的值）。
 * points 依時間先後傳入，同一日期出現多次時以後面的為準。有任何新增才回傳。
 */
export function fillMissing(h: NavHistory | undefined, points: NavPoint[]): NavHistory | undefined {
  const have = new Set(h?.dates ?? []);
  const latest = new Map<string, NavPoint>();
  for (const p of points) if (!have.has(p.date)) latest.set(p.date, p);
  return mergeHistoryAll(h, [...latest.values()]);
}

/**
 * 依序併入多筆（同一日期以後面的為準，規則同 mergeHistory）；有任何變化才回傳。
 * 回補一次併入兩千多筆，所以用 Map 一次合併再排序，不逐筆複製陣列。
 */
export function mergeHistoryAll(h: NavHistory | undefined, points: NavPoint[]): NavHistory | undefined {
  const byDate = new Map<string, number>((h?.dates ?? []).map((d, i) => [d, h!.navs[i]]));
  let changed = false;
  for (const p of points) {
    const nav = navNumber(p.nav);
    if (nav === undefined || !/^\d{4}\/\d{2}\/\d{2}$/.test(p.date)) continue;
    if (byDate.get(p.date) === nav) continue;
    byDate.set(p.date, nav);
    changed = true;
  }
  if (!changed) return undefined;
  const dates = [...byDate.keys()].sort();
  return { dates, navs: dates.map((d) => byDate.get(d)!) };
}
