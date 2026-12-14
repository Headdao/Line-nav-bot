import { defaultShortName, mergeKey, parseFundName, seriesNameFromTitle } from './naming.js';
import type { FundInfo, NavPoint, ProductConfig, ProductPage, ReportLine } from './types.js';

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

export type CatalogEntry = FundInfo & { seriesName: string; emoji: string; seriesOrder: number };

export interface Catalog {
  /** 代號 → 標的資訊與所屬系列 */
  funds: Map<string, CatalogEntry>;
}

export const catalogToJSON = (c: Catalog): Record<string, CatalogEntry> => Object.fromEntries(c.funds);
export const catalogFromJSON = (o: Record<string, CatalogEntry> | undefined): Catalog => ({
  funds: new Map(Object.entries(o ?? {})),
});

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
 * 依保單順序建立標的目錄。同一標的出現在多張保單時，只歸在順序最前的系列。
 */
export function buildCatalog(products: ProductConfig[], pages: ProductPage[]): Catalog {
  const funds: Catalog['funds'] = new Map();
  products.forEach((cfg, order) => {
    const page = pages.find((p) => p.code.toUpperCase() === cfg.code.toUpperCase());
    if (!page) return;
    const seriesName = cfg.seriesName ?? seriesNameFromTitle(page.title);
    const emoji = cfg.emoji ?? DEFAULT_EMOJI;
    for (const raw of page.funds) {
      if (funds.has(raw.code)) continue;
      funds.set(raw.code, { ...parseFundName(raw), seriesName, emoji, seriesOrder: order });
    }
  });
  return { funds };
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
  footerParts.push(opts.footer ?? '資料來源：法巴人壽官網，僅供參考');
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
