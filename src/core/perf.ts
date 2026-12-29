/**
 * 每日績效與撥回（計畫 PR 3b、SPEC §2.1、§3.1）：把抓到的頁面組成 snapshots/latest.perf。純函式。
 *
 * - 每個代號（月撥現、轉投入…）各一筆，不合併。
 * - 單檔失敗（連線錯誤、頁面不對）沿用前一次的資料；績效頁好、撥回頁壞時，只有撥回沿用舊的。
 * - asOf：官網績效頁沒有資料日期，用抓取當時這檔的淨值日期。
 */
import type { TrackRecord } from './track.js';
import { latestDist, type DistInfo } from './dist.js';
import type { NavHistory } from './history.js';
import type { NavPoint } from './types.js';
import type { DistPage } from '../scraper/dist.js';
import type { PerfTable } from '../scraper/perf.js';

export interface PerfDistPages {
  perf?: PerfTable;
  dist?: DistPage;
}

/** snapshots/latest.perf[code] */
export interface FundPerf extends PerfTable {
  asOf: string;
  dist?: DistInfo;
  /** 長期紀錄（滾動三年、連續撥回）；只有已回補成立以來淨值的代號才有 */
  track?: TrackRecord;
  sourceUrl: string;
}

export type PerfResult = { ok: true; pages: PerfDistPages } | { ok: false; error: string };

export function buildPerf(
  prev: Record<string, FundPerf>,
  results: Record<string, PerfResult>,
  navs: Record<string, NavPoint>,
  sourceUrl: (code: string) => string,
  histories: Record<string, NavHistory> = {},
) {
  const perf: Record<string, FundPerf> = {};
  const failed: string[] = [];
  let updated = 0;
  for (const [code, r] of Object.entries(results)) {
    const old = prev[code];
    if (!r.ok || !r.pages.perf) {
      failed.push(code);
      if (old) perf[code] = old;
      continue;
    }
    const next: FundPerf = { asOf: navs[code]?.date ?? old?.asOf ?? '', ...r.pages.perf, sourceUrl: sourceUrl(code) };
    // 撥回頁壞了沿用舊的；正常但沒有紀錄（累積型）就不放 dist
    const dist = r.pages.dist ? latestDist(r.pages.dist, histories[code]) : old?.dist;
    if (dist) next.dist = dist;
    perf[code] = next;
    updated++;
  }
  // 這次沒抓的代號（例如已下架）不保留，跟 funds 一致
  return { perf, updated, failed };
}

/** 撥回公告上沒有淨值、需要用 history 補的代號（只讀這些，不必每天讀 150 份 history）。 */
export function needsHistory(results: Record<string, PerfResult>): string[] {
  return Object.entries(results)
    .filter(([, r]) => r.ok && r.pages.dist?.records[0] && !r.pages.dist.records[0].nav)
    .map(([c]) => c);
}
