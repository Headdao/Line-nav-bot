/**
 * 回補成立以來的淨值與撥回（SPEC-v2 §3.14.1、§3.14.2，計劃 PR T1）。
 *
 * - 淨值：moneydj 淨值頁自訂區間，一檔一次請求就是成立以來每一天，依日期併進 history/{code}；
 *   同一天兩邊都有、數字不同時以這次讀到的為準（官網更正）。可重跑，結果相同。
 * - 撥回：資產撥回公告頁本來就列成立以來全部撥回，整份寫進 dists/{code}（沒變不寫）。
 * - 節流：moneydj 連續快速請求會回 404 頁（實測 2026/12/17），每次請求間隔 delayMs（預設 3 秒）；
 *   404、連線錯誤或空表重試 retries 次（間隔 retryDelayMs，預設 10 秒），仍失敗就列進 failed，下次再補。
 * - 每檔都自己抓（不只抓月撥現／轉投入的組頭）：兩邊撥回表各自獨立，淨值也不保證永遠相同。
 */
import { mergeHistoryAll, type NavHistory } from '../core/history.js';
import { distHistoryFromPage, sameDistHistory, type DistHistory } from '../core/dists.js';
import type { NavPoint } from '../core/types.js';
import type { DistPage } from '../scraper/dist.js';

export interface BackfillDeps {
  fetchNavRange(code: string, to: string): Promise<NavPoint[]>;
  fetchDistPage(code: string): Promise<DistPage | undefined>;
  getHistories(codes: string[]): Promise<Record<string, NavHistory>>;
  getDists(codes: string[]): Promise<Record<string, DistHistory>>;
  /** 整份寫入（不是合併單筆） */
  saveHistoryDocs(docs: Record<string, NavHistory>): Promise<void>;
  saveDists(docs: Record<string, DistHistory>): Promise<void>;
  /** 每檔寫入成功後呼叫（記下已回補，中斷後重跑可略過）；只在 write: true 時呼叫 */
  onDone?(code: string): Promise<void>;
  sleep?(ms: number): Promise<void>;
  log?(msg: string): void;
}

export interface BackfillOptions {
  /** 迄日 YYYY/MM/DD（台北今天） */
  to: string;
  /** false：只抓、只印，不寫入（腳本預設） */
  write?: boolean;
  delayMs?: number;
  retries?: number;
  retryDelayMs?: number;
}

export interface BackfillRow {
  code: string;
  /** 回補後的筆數、起訖日 */
  count: number;
  first?: string;
  last?: string;
  /** 這次新增的日期數（官網更正同一天的值不算） */
  added: number;
  /** 撥回次數；撥回公告頁讀不到（例如官網該頁 HTTP 500）時 null，淨值照樣寫入 */
  dists: number | null;
  distError?: string;
}

export interface BackfillResult {
  done: BackfillRow[];
  failed: { code: string; reason: string }[];
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function backfillCodes(deps: BackfillDeps, codes: string[], opts: BackfillOptions): Promise<BackfillResult> {
  const sleep = deps.sleep ?? defaultSleep;
  const log = deps.log ?? console.log;
  const { delayMs = 3000, retries = 2, retryDelayMs = 10_000, write = false } = opts;
  const out: BackfillResult = { done: [], failed: [] };
  if (!codes.length) return out;
  const [histories, dists] = await Promise.all([deps.getHistories(codes), deps.getDists(codes)]);
  let first = true;

  // 一個請求：間隔、重試；empty(v) 為真也算失敗
  const attempt = async <T>(what: string, fn: () => Promise<T>, empty: (v: T) => boolean): Promise<T> => {
    let last = '';
    for (let i = 0; i <= retries; i++) {
      if (!first) await sleep(i === 0 ? delayMs : retryDelayMs);
      first = false;
      try {
        const v = await fn();
        if (!empty(v)) return v;
        last = `${what}是空的`;
      } catch (e) {
        last = `${what}：${(e as Error).message}`;
      }
    }
    throw new Error(last);
  };

  for (const code of codes) {
    try {
      const points = await attempt('淨值表', () => deps.fetchNavRange(code, opts.to), (v) => v.length === 0);
      // 撥回公告頁壞掉（DMA097 官網該頁固定 HTTP 500，2026/12/17）不擋淨值回補：淨值照寫、照樣記為已回補。
      // 走勢與每日核對會借同組淨值相同代號的撥回（pickDists）；每日排程讀到撥回公告時會寫進 dists/{code}。
      let page: DistPage | undefined;
      let distError: string | undefined;
      try {
        page = await attempt('撥回公告', () => deps.fetchDistPage(code), (v) => v === undefined);
      } catch (e) {
        distError = (e as Error).message;
      }
      const before = histories[code];
      // 由舊到新併入；同日以這次讀到的為準
      const merged = mergeHistoryAll(before, [...points].sort((a, b) => a.date.localeCompare(b.date)));
      const h = merged ?? before ?? { dates: [], navs: [] };
      const d = page ? distHistoryFromPage(page) : undefined;
      const row: BackfillRow = {
        code,
        count: h.dates.length,
        first: h.dates[0],
        last: h.dates.at(-1),
        added: h.dates.length - (before?.dates.length ?? 0),
        dists: d ? d.baseDates.length : null,
        ...(distError ? { distError } : {}),
      };
      if (write) {
        if (merged) await deps.saveHistoryDocs({ [code]: merged });
        if (d && !sameDistHistory(dists[code], d)) await deps.saveDists({ [code]: d });
        await deps.onDone?.(code);
      }
      out.done.push(row);
      log(`${code}：淨值 ${row.count} 筆（${row.first ?? '—'} ～ ${row.last ?? '—'}，新增 ${row.added}），${row.dists === null ? `撥回公告讀不到（${distError}），淨值照寫` : `撥回 ${row.dists} 次`}`);
    } catch (e) {
      out.failed.push({ code, reason: (e as Error).message });
      log(`${code} 回補失敗：${(e as Error).message}`);
    }
  }
  return out;
}

/** 每天排程最多自動回補幾檔（速報之後；比爾沒跑腳本時也會在幾週內自己補完） */
export const DAILY_BACKFILL_LIMIT = 10;

/** 還沒回補過的代號（依代號排序，最多 limit 檔） */
export function pendingBackfill(codes: string[], backfilled: string[] | undefined, limit = DAILY_BACKFILL_LIMIT): string[] {
  const done = new Set(backfilled ?? []);
  return [...codes].filter((c) => !done.has(c)).sort().slice(0, limit);
}
