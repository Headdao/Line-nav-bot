/**
 * 分享圖卡的內容（計畫 PR 9、SPEC §3.8、LIFF-DESIGN §5.14）。純函式：輸入快照資料，輸出圖卡上要印的字與快取鍵。
 * 撥回率 = 每單位撥回金額 ÷ 基準日淨值（SPEC §0.1），跟 LIFF 單檔頁同一個算法。
 */
import { createHash } from 'node:crypto';
import type { DistHistory } from '../core/dists.js';
import type { NavHistory } from '../core/history.js';
import { siblings } from '../core/report.js';
import { rangeStart, trendSeries } from '../core/trend.js';
import { TREND_CHECK_TOLERANCE } from '../core/trend-check.js';
import { baseDateOf, displayName } from '../webhook/commands.js';
import type { ApiData } from '../api/api.js';

/** 圖卡版面或內容規則改了就升版，舊圖不會被沿用（v2：PR 10 加上下一次基準日）。 */
export const CARD_VERSION = 'v2';
export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;
/** 加上一年績效圖時圖卡加長（比爾 2027/01/02） */
export const CARD_HEIGHT_TREND = 1620;
/** 圖卡只印一行資料來源；長段警語另外當第二則文字訊息送出（比爾 2026/12/16） */
export const CARD_SOURCE = '資料來源：法巴人壽官網・僅供參考';
/** 一年大約 240 個淨值日；中間缺漏太多時終點仍可能對得上官網，但線會失真，不出圖 */
export const CARD_TREND_MIN_POINTS = 200;
/** 有績效圖的圖卡：底部文字由比爾 2027/01/02 指定；短警語印在圖上，圖片單獨轉傳時也看得到 */
export const CARD_TREND_SOURCE = '資料來源：全期報酬率請參閱法巴人壽官網。';
export const CARD_TREND_WARNING = '以往之投資績效不保證未來之投資收益。';
export const CARD_TREND_DIST_WARNING = '撥回機制來源可能為本金，且撥回率或撥回金額非固定。';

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
  /** 加上一年績效圖；圖上的數字就是一年報酬，所以打開時一年報酬一定一起印 */
  trend: boolean;
}

/** 一年績效圖：每個淨值日的報酬（%，期初 = 0）。noDist = 累積型，只畫含撥回那條線 */
export interface CardTrend {
  from: string;
  to: string;
  withDist: number[];
  withoutDist: number[];
  noDist: boolean;
  /** 官網「成立以來」報酬；官網沒列時省略 */
  since?: { withDist: string; withoutDist: string };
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
  trend?: CardTrend;
  /** 印在圖上的短警語（只有加績效圖時） */
  warning?: string;
  source: string;
}

export const cardHeight = (v: CardView) => (v.trend ? CARD_HEIGHT_TREND : CARD_HEIGHT);

export const pct = (n: number) => {
  const s = Math.abs(n).toFixed(2);
  return Number(s) === 0 ? `${s}%` : `${n > 0 ? '+' : '-'}${s}%`;
};

const perfOf = (data: ApiData, code: string) => (data.perf?.[code] ?? undefined) as PerfLike | undefined;

/** 依 order 找第一筆含撥回、不含撥回「一年」都有值的績效；cardAvailability 和 cardView 共用，兩邊結果一定一致。 */
export function findOneYearPerf(data: ApiData, order: string[]): PerfLike | undefined {
  const c = oneYearPerfCode(data, order);
  return c ? perfOf(data, c) : undefined;
}

function oneYearPerfCode(data: ApiData, order: string[]): string | undefined {
  return order.find((c) => perfOf(data, c)?.withDist?.['一年'] != null && perfOf(data, c)?.withoutDist?.['一年'] != null);
}

const orderOf = (data: ApiData, code: string) => [code, ...siblings(data.catalog, code).filter((c) => c !== code)];

/** 績效圖要讀哪個代號的淨值與撥回：跟圖卡上「一年報酬」同一個代號，線的終點才會等於印出的數字；未滿一年時 undefined */
export const cardTrendCode = (data: ApiData, code: string) => oneYearPerfCode(data, orderOf(data, code));

/**
 * 一年績效圖。終點必須跟官網一年報酬相符（含、不含撥回都在 0.05 個百分點內），否則不出圖，避免線和數字對不上。
 * 官網績效頁可能比淨值晚一天更新，所以用績效日期和前一個淨值日各試一次（同每日核對 checkTrend）。
 */
export function cardTrend(perf: PerfLike | undefined, h: NavHistory | undefined, d: DistHistory | undefined): CardTrend | undefined {
  const w = perf?.withDist?.['一年'];
  const wo = perf?.withoutDist?.['一年'];
  if (w == null || wo == null || !perf?.asOf || !h?.dates.length) return undefined;
  let last = h.dates.length - 1;
  while (last >= 0 && h.dates[last] > perf.asOf) last--;
  for (const end of [last, last - 1]) {
    if (end < 1) continue;
    const cut = { dates: h.dates.slice(0, end + 1), navs: h.navs.slice(0, end + 1) };
    const start = rangeStart(cut, '1y');
    if (start === undefined) continue;
    const pts = trendSeries(cut, d, start);
    const p = pts[pts.length - 1];
    if (pts.length < CARD_TREND_MIN_POINTS || Math.abs(p.withDist - w) > TREND_CHECK_TOLERANCE || Math.abs(p.withoutDist - wo) > TREND_CHECK_TOLERANCE) continue;
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const sw = perf.withDist?.['成立以來'];
    const swo = perf.withoutDist?.['成立以來'];
    return {
      from: pts[0].date,
      to: p.date,
      withDist: pts.map((x) => r2(x.withDist)),
      withoutDist: pts.map((x) => r2(x.withoutDist)),
      noDist: !d?.baseDates.length,
      ...(sw != null && swo != null ? { since: { withDist: pct(sw), withoutDist: pct(swo) } } : {}),
    };
  }
  return undefined;
}

/** 這檔（或同組）有沒有可放上圖卡的撥回／一年報酬；分享頁用來決定開關能不能開。 */
export function cardAvailability(data: ApiData, code: string, trend?: CardTrend): CardOptions {
  const order = orderOf(data, code);
  const dist = order.some((c) => {
    const d = perfOf(data, c)?.dist;
    return !!d?.baseDate && (d.baseNav ?? 0) > 0 && typeof d.amount === 'number';
  });
  const perf = !!findOneYearPerf(data, order);
  return { dist, perf, trend: !!trend };
}

/** 依開關組出圖卡內容；沒有資料的區塊即使開關打開也不印。trend 由 cardTrend 算好傳入。 */
export function cardView(data: ApiData, code: string, opts: CardOptions, trend?: CardTrend): CardView | undefined {
  const f = data.catalog.funds.get(code);
  const nav = data.navs[code];
  if (!f || !nav) return undefined;
  const group = siblings(data.catalog, code);
  const order = orderOf(data, code);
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
  const withTrend = opts.trend && !!trend;
  if (opts.perf || withTrend) {
    const p = findOneYearPerf(data, order);
    if (p) view.perf = { withDist: pct(p.withDist!['一年']!), withoutDist: pct(p.withoutDist!['一年']!), asOf: p.asOf ?? '' };
  }
  if (withTrend && view.perf) {
    view.trend = trend;
    view.warning = CARD_TREND_WARNING + (trend!.noDist && !view.dist ? '' : CARD_TREND_DIST_WARNING);
    view.source = CARD_TREND_SOURCE;
  }
  return view;
}

/** 快取鍵：版本 + 代號 + 實際印出的內容（含淨值日、績效日、撥回基準日）。內容一樣就沿用同一張圖。 */
export function cardKey(view: CardView): string {
  const raw = JSON.stringify([CARD_VERSION, view]);
  return createHash('sha256').update(raw).digest('hex').slice(0, 32);
}
