/**
 * 分享圖卡的內容（計畫 PR 9、SPEC §3.8、LIFF-DESIGN §5.14）。純函式：輸入快照資料，輸出圖卡上要印的字與快取鍵。
 * 撥回率 = 每單位撥回金額 ÷ 基準日淨值（SPEC §0.1），跟 LIFF 單檔頁同一個算法。
 */
import { createHash } from 'node:crypto';
import { siblings } from '../core/report.js';
import { baseDateOf, displayName } from '../webhook/commands.js';
import type { ApiData } from '../api/api.js';

/** 圖卡版面或內容規則改了就升版，舊圖不會被沿用（v2：PR 10 加上下一次基準日）。 */
export const CARD_VERSION = 'v2';
export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;
/** 圖卡只印一行資料來源；長段警語另外當第二則文字訊息送出（比爾 2026/12/16） */
export const CARD_SOURCE = '資料來源：法巴人壽官網・僅供參考';

export interface PerfLike {
  asOf?: string;
  withDist?: Record<string, number>;
  withoutDist?: Record<string, number>;
  dist?: { amount?: number; baseDate?: string; baseNav?: number };
}

export interface CardOptions {
  /** 顯示當次撥回 */
  dist: boolean;
  /** 顯示一年報酬（含／不含撥回） */
  perf: boolean;
}

export interface CardView {
  code: string;
  kicker: string;
  name: string;
  nav: string;
  navDate: string;
  /** label：哪個代號的撥回，例如「DMA112 月撥現」 */
  dist?: { label: string; rate: string; baseDate: string; nextBaseDate?: string };
  perf?: { withDist: string; withoutDist: string; asOf: string };
  source: string;
}

const pct = (n: number) => {
  const s = Math.abs(n).toFixed(2);
  return Number(s) === 0 ? `${s}%` : `${n > 0 ? '+' : '-'}${s}%`;
};

const perfOf = (data: ApiData, code: string) => (data.perf?.[code] ?? undefined) as PerfLike | undefined;

/** 依 order 找第一筆含撥回、不含撥回「一年」都有值的績效；cardAvailability 和 cardView 共用，兩邊結果一定一致。 */
export function findOneYearPerf(data: ApiData, order: string[]): PerfLike | undefined {
  return order.map((c) => perfOf(data, c)).find((p) => p?.withDist?.['一年'] != null && p?.withoutDist?.['一年'] != null);
}

/** 這檔（或同組）有沒有可放上圖卡的撥回／一年報酬；分享頁用來決定開關能不能開。 */
export function cardAvailability(data: ApiData, code: string): CardOptions {
  const group = siblings(data.catalog, code);
  const order = [code, ...group.filter((c) => c !== code)];
  const dist = order.some((c) => {
    const d = perfOf(data, c)?.dist;
    return !!d?.baseDate && (d.baseNav ?? 0) > 0 && typeof d.amount === 'number';
  });
  const perf = !!findOneYearPerf(data, order);
  return { dist, perf };
}

/** 依開關組出圖卡內容；沒有資料的區塊即使開關打開也不印。 */
export function cardView(data: ApiData, code: string, opts: CardOptions): CardView | undefined {
  const f = data.catalog.funds.get(code);
  const nav = data.navs[code];
  if (!f || !nav) return undefined;
  const group = siblings(data.catalog, code);
  const order = [code, ...group.filter((c) => c !== code)];
  const kicker = [...group.map((c) => `${c} ${data.catalog.funds.get(c)?.variant ?? ''}`.trim()), f.currency].filter(Boolean).join('｜');
  const view: CardView = { code, kicker, name: displayName(data, code), nav: nav.nav, navDate: nav.date, source: CARD_SOURCE };

  if (opts.dist) {
    for (const c of order) {
      const d = perfOf(data, c)?.dist;
      if (d?.baseDate && (d.baseNav ?? 0) > 0 && typeof d.amount === 'number') {
        const variant = data.catalog.funds.get(c)?.variant ?? '';
        const next = baseDateOf(data, code)?.next;
        view.dist = { label: `${c} ${variant}`.trim(), rate: `${((d.amount / d.baseNav!) * 100).toFixed(3)}%`, baseDate: d.baseDate, ...(next ? { nextBaseDate: next } : {}) };
        break;
      }
    }
  }
  if (opts.perf) {
    const p = findOneYearPerf(data, order);
    if (p) view.perf = { withDist: pct(p.withDist!['一年']!), withoutDist: pct(p.withoutDist!['一年']!), asOf: p.asOf ?? '' };
  }
  return view;
}

/** 快取鍵：版本 + 代號 + 實際印出的內容（含淨值日、績效日、撥回基準日）。內容一樣就沿用同一張圖。 */
export function cardKey(view: CardView): string {
  const raw = JSON.stringify([CARD_VERSION, view]);
  return createHash('sha256').update(raw).digest('hex').slice(0, 32);
}
