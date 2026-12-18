import { defaultShortName, mergeKey, parseFundName, seriesNameFromTitle } from './naming.js';
import type { FundInfo, NavPoint, ProductConfig, ProductPage, ReportLine } from './types.js';
import { UNIFIED_DISCLAIMER } from './app-config.js';

export const DEFAULT_EMOJI = '🔸';
export const CLOSED_EMOJI = '🔹';
export const LINE_TEXT_LIMIT = 5000;
export const LINE_MAX_MESSAGES = 5;

export interface ReportOptions {
  /** 代號 → 顯示名稱覆寫，套用到包含該代號的整行 */
  nameOverrides?: Record<string, string>;
  queryUrl?: string;
  footer?: string;
}

export type CatalogEntry = FundInfo & {
  seriesName: string;
  emoji: string;
  seriesOrder: number;
  /** 這個標的出現的所有系列（依保單順序），例如 [好利成彰, 金色榮耀] */
  allSeries: string[];
};

export interface SeriesInfo {
  name: string;
  /** 官網保單代號，例如 UA0053 */
  product?: string;
  emoji: string;
  order: number;
  /** 完整列出：重疊的標的也列在這個系列，可整個系列訂閱 */
  complete: boolean;
  codes: string[];
}

export interface Catalog {
  /** 代號 → 標的資訊與主要所屬系列 */
  funds: Map<string, CatalogEntry>;
  series: SeriesInfo[];
}

export interface Subscription {
  codes: string[];
  /** 訂閱的完整系列名稱 */
  series: string[];
  /** 單檔訂閱要放在哪個商品下：組內第一個代號 → 商品名稱。未指定時用主要商品。 */
  placement?: Record<string, string>;
  /**
   * 整個商品訂閱裡移除的標的：商品名稱 → 代號（同組代號都列）。商品之後新上架的標的照樣自動加入，
   * 只有這裡列的不顯示（比爾 2026/12/18）。
   */
  excluded?: Record<string, string[]>;
}

/** 整個商品訂閱實際顯示的代號（扣掉移除的） */
export function seriesCodes(sub: Subscription, s: { name: string; codes: string[] }): string[] {
  const ex = new Set(sub.excluded?.[s.name] ?? []);
  return s.codes.filter((c) => !ex.has(c));
}

export const catalogToJSON = (c: Catalog) => ({ funds: Object.fromEntries(c.funds), series: c.series });
export function catalogFromJSON(o: any): Catalog {
  // 舊格式：直接是 代號 → 標的；舊資料沒有 allSeries
  const raw: Record<string, CatalogEntry> = o && !o.funds ? o : (o?.funds ?? {});
  const funds = new Map(Object.entries(raw).map(([k, f]) => [k, { ...f, allSeries: f.allSeries ?? [f.seriesName] }]));
  return { funds, series: o?.series ?? [] };
}

/** 系列標籤，例如「《好利成彰》《金色榮耀》」 */
export const seriesTags = (catalog: Catalog, code: string) =>
  (catalog.funds.get(code)?.allSeries ?? []).map((s) => `《${s}》`).join('');

/** 把一個系列的標的暫時歸到該系列，用來產生完整系列區塊。 */
function withSeries(catalog: Catalog, s: SeriesInfo): Catalog {
  const funds = new Map(catalog.funds);
  for (const c of s.codes) {
    const f = funds.get(c);
    if (f) funds.set(c, { ...f, seriesName: s.name, emoji: s.emoji, seriesOrder: s.order });
  }
  return { funds, series: catalog.series };
}

/** 與某代號同一組（只差撥回方式）的全部代號，例如 DMA118 → [DMA118, DMA119]。 */
export function siblings(catalog: Catalog, code: string): string[] {
  const f = catalog.funds.get(code);
  if (!f) return [];
  const key = `${f.seriesOrder}|${f.closed}|${mergeKey(f)}`;
  return [...catalog.funds.values()]
    .filter((x) => `${x.seriesOrder}|${x.closed}|${mergeKey(x)}` === key)
    .map((x) => x.code)
    .sort();
}

/**
 * 依保單順序建立標的目錄。同一標的出現在多張保單時，主要系列為順序最前的「非完整列出」保單；
 * 只出現在完整列出保單的標的，主要系列就是該保單。
 */
export function buildCatalog(products: ProductConfig[], pages: ProductPage[]): Catalog {
  const funds: Catalog['funds'] = new Map();
  const series: SeriesInfo[] = [];
  products.forEach((cfg, order) => {
    const page = pages.find((p) => p.code.toUpperCase() === cfg.code.toUpperCase());
    if (!page) return;
    series.push({
      name: cfg.seriesName ?? seriesNameFromTitle(page.title),
      product: cfg.code.toUpperCase(),
      emoji: cfg.emoji ?? DEFAULT_EMOJI,
      order,
      complete: !!cfg.complete,
      codes: page.funds.map((f) => f.code),
    });
  });
  for (const pass of [false, true]) {
    for (const s of series.filter((x) => x.complete === pass)) {
      const page = pages.find((p) => p.code.toUpperCase() === products[s.order].code.toUpperCase())!;
      for (const raw of page.funds) {
        if (funds.has(raw.code)) continue;
        const allSeries = series.filter((x) => x.codes.includes(raw.code)).map((x) => x.name);
        funds.set(raw.code, { ...parseFundName(raw), seriesName: s.name, emoji: s.emoji, seriesOrder: s.order, allSeries });
      }
    }
  }
  return { funds, series };
}

/**
 * 依訂閱產生速報行：完整系列以整個區塊列出，單檔訂閱列在主要系列；
 * 已被訂閱系列涵蓋的單檔不重複列，停售區塊依代號去重。
 */
export function buildSubscriptionLines(
  catalog: Catalog,
  navs: Record<string, NavPoint | undefined>,
  sub: Subscription,
  opts: ReportOptions = {},
): ReportLine[] {
  const subSeries = catalog.series.filter((s) => s.complete && sub.series.includes(s.name));
  const covered = new Set(subSeries.flatMap((s) => seriesCodes(sub, s)));
  // 單檔訂閱依使用者指定的商品分組，未指定或已無該商品時用主要商品
  const byTarget = new Map<string, string[]>();
  for (const c of sub.codes.filter((x) => !covered.has(x))) {
    const head = siblings(catalog, c)[0] ?? c;
    const want = sub.placement?.[head];
    const target = want && catalog.series.some((s) => s.name === want && s.codes.includes(c)) ? want : '';
    byTarget.set(target, [...(byTarget.get(target) ?? []), c]);
  }
  const lines: ReportLine[] = [];
  for (const [target, cs] of byTarget) {
    const s = catalog.series.find((x) => x.name === target);
    lines.push(...buildLines(s ? withSeries(catalog, s) : catalog, navs, cs, opts));
  }
  for (const s of subSeries) lines.push(...buildLines(withSeries(catalog, s), navs, seriesCodes(sub, s), opts));
  const seenClosed = new Set<string>();
  const seenLine = new Set<string>();
  return lines
    .filter((l) => {
      const k = `${l.seriesOrder}|${l.codes.join(',')}`;
      if (seenLine.has(k)) return false;
      seenLine.add(k);
      return true;
    })
    .sort((a, b) => a.seriesOrder - b.seriesOrder || a.codes[0].localeCompare(b.codes[0]))
    .filter((l) => {
      if (!l.closed) return true;
      const k = l.codes.join(',');
      if (seenClosed.has(k)) return false;
      seenClosed.add(k);
      return true;
    });
}

/** 代號串：DMA118/119 */
export function formatCodes(codes: string[]): string {
  const sorted = [...codes].sort();
  return sorted.map((c, i) => (i === 0 ? c : c.replace(/^DMA/, ''))).join('/');
}

/**
 * 把選到的代號組成速報行。同組（撥回方式不同）且同日同淨值者合併為一行，
 * 淨值不一致時自動拆開並標示撥回方式。
 */
export function buildLines(
  catalog: Catalog,
  navs: Record<string, NavPoint | undefined>,
  codes: Iterable<string>,
  opts: ReportOptions = {},
): ReportLine[] {
  const groups = new Map<string, string[]>();
  for (const code of codes) {
    const f = catalog.funds.get(code);
    if (!f || !navs[code]) continue;
    const key = `${f.seriesOrder}|${f.closed}|${mergeKey(f)}`;
    groups.set(key, [...(groups.get(key) ?? []), code]);
  }

  const lines: ReportLine[] = [];
  for (const groupCodes of groups.values()) {
    const byValue = new Map<string, string[]>();
    for (const c of groupCodes) {
      const n = navs[c]!;
      const k = `${n.date}|${n.nav}`;
      byValue.set(k, [...(byValue.get(k) ?? []), c]);
    }
    const split = byValue.size > 1;
    for (const cs of byValue.values()) {
      const first = catalog.funds.get(cs[0])!;
      const override = cs.map((c) => opts.nameOverrides?.[c]).find(Boolean);
      const name0 = override ?? defaultShortName(first);
      const label = split || first.variant === '累積' || first.variant.endsWith('N') ? first.variant : '';
      const name = label ? `${name0}-${label}` : name0;
      const nav = navs[cs[0]]!;
      lines.push({
        codes: [...cs].sort(),
        name,
        nav: nav.nav,
        date: nav.date,
        closed: first.closed,
        seriesName: first.seriesName,
        emoji: first.emoji,
        seriesOrder: first.seriesOrder,
      });
    }
  }
  return lines.sort((a, b) => a.seriesOrder - b.seriesOrder || a.codes[0].localeCompare(b.codes[0]));
}

function mostCommon(values: string[]): string {
  const count = new Map<string, number>();
  for (const v of values) count.set(v, (count.get(v) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0] ?? '';
}

const shortDate = (d: string) => d.slice(5); // 2026/12/09 → 12/09

function lineText(l: ReportLine, emoji: string, headerDate: string): string {
  const dateNote = l.date !== headerDate ? `(${shortDate(l.date)})` : '';
  return `${emoji}${l.name}(${formatCodes(l.codes)})：${l.nav}${dateNote}`;
}

/**
 * 產生純文字速報，回傳一或多段（每段 ≤ 5000 字元，最多 5 段）。
 */
export function formatReport(lines: ReportLine[], opts: ReportOptions = {}): string[] {
  const header = '💎法巴人壽淨值速報';
  const footerParts: string[] = [];
  if (opts.queryUrl) footerParts.push(`🔎淨值查詢連結\n${opts.queryUrl}`);
  footerParts.push(opts.footer ?? UNIFIED_DISCLAIMER);
  const footer = footerParts.join('\n');

  if (lines.length === 0) return [`${header}\n\n目前沒有可顯示的淨值資料。\n\n${footer}`];

  const blocks: string[] = [];
  const open = lines.filter((l) => !l.closed);
  const closed = lines.filter((l) => l.closed);

  const seriesOrder = [...new Set(open.map((l) => l.seriesOrder))];
  for (const order of seriesOrder) {
    const ls = open.filter((l) => l.seriesOrder === order);
    const date = mostCommon(ls.map((l) => l.date));
    blocks.push([`《${ls[0].seriesName}》${date}`, ...ls.map((l) => lineText(l, l.emoji, date))].join('\n'));
  }
  if (closed.length) {
    const date = mostCommon(lines.map((l) => l.date));
    blocks.push(
      ['🔷以下投資標的於2023/7/1後不提供新契約', ...closed.map((l) => lineText(l, CLOSED_EMOJI, date))].join('\n'),
    );
  }

  // 依區塊切段，每段不超過上限
  const chunks: string[] = [];
  let cur = header;
  for (const b of [...blocks, footer]) {
    const next = `${cur}\n\n${b}`;
    if (next.length > LINE_TEXT_LIMIT && cur !== '') {
      chunks.push(cur);
      cur = b;
    } else {
      cur = next;
    }
  }
  chunks.push(cur);
  return chunks.slice(0, LINE_MAX_MESSAGES);
}
