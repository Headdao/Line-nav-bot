import { NAME_OVERRIDES } from '../config.js';
import { defaultShortName } from './naming.js';
import type { Catalog } from './report.js';
import type { ProductConfig, ProductPage } from './types.js';

const MAX_LIST = 10;

const nameOf = (catalog: Catalog, code: string) => {
  const f = catalog.funds.get(code);
  return f ? (NAME_OVERRIDES[code] ?? defaultShortName(f)) : code;
};

function list(items: string[]): string[] {
  return items.length > MAX_LIST ? [...items.slice(0, MAX_LIST), `…等共 ${items.length} 檔`] : items;
}

/** 比對前後兩次的標的目錄，回傳要通知管理者的文字（無變化時為空陣列）。 */
export function diffCatalog(prev: Catalog | undefined, next: Catalog): string[] {
  if (!prev || prev.funds.size === 0) return [];
  const added = [...next.funds.keys()].filter((c) => !prev.funds.has(c)).sort();
  const removed = [...prev.funds.keys()].filter((c) => !next.funds.has(c)).sort();
  const out: string[] = [];
  if (added.length) {
    out.push(
      ['🆕新增標的（已自動納入，簡稱為自動產生）', ...list(added.map((c) => `${c} ${nameOf(next, c)}《${next.funds.get(c)!.seriesName}》`))].join('\n'),
    );
  }
  if (removed.length) {
    out.push(['⚠️下架標的（已從清單移除）', ...list(removed.map((c) => `${c} ${nameOf(prev, c)}`))].join('\n'));
  }
  return out;
}

export interface UnlistedProduct {
  code: string;
  title: string;
  /** 不在目前目錄中的 DMA 代號 */
  newCodes: string[];
  total: number;
}

/** 掃描官網保單代號區間（略過 exclude），回傳讀得到的保單頁。 */
export async function scanProducts(
  fetchProduct: (code: string) => Promise<ProductPage>,
  exclude: Set<string>,
  { from = 1, to = 200, concurrency = 4 } = {},
): Promise<ProductPage[]> {
  const queue = Array.from({ length: to - from + 1 }, (_, i) => `UA${String(from + i).padStart(4, '0')}`).filter(
    (c) => !exclude.has(c),
  );
  const pages: ProductPage[] = [];
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (let code = queue.shift(); code; code = queue.shift()) {
        try {
          pages.push(await fetchProduct(code));
        } catch {
          // 不存在或暫時失敗的保單頁略過
        }
      }
    }),
  );
  return pages.sort((a, b) => a.code.localeCompare(b.code));
}

/** 掃描結果中，含有目前目錄沒有的 DMA 的保單。 */
export function findUnlisted(pages: ProductPage[], catalog: Catalog): UnlistedProduct[] {
  return pages
    .map((page) => ({
      code: page.code,
      title: page.title,
      newCodes: [...new Set(page.funds.map((f) => f.code).filter((c) => !catalog.funds.has(c)))].sort(),
      total: page.funds.length,
    }))
    .filter((p) => p.newCodes.length);
}

/** 官網「投資型商品專區」上的商品名稱（每個「投資標的請按此」連結的 q 參數）。 */
export const PRODUCT_LIST_URL = 'https://life.cardif.com.tw/zh-TW/a211';
export function parseProductList(html: string): string[] {
  const names = [...html.matchAll(/queryProd\.djhtm\?q=([^"'&<>\s]+)/g)].map((m) => {
    try {
      return decodeURIComponent(m[1]).trim();
    } catch {
      return m[1].trim();
    }
  });
  return [...new Set(names.filter(Boolean))];
}

/** 保單全名正好是「法商法國巴黎人壽{商品}變額年金保險」時回傳商品名稱（排除外幣、乙型、萬能壽險）。 */
export function annuityName(title: string): string | undefined {
  const m = title.trim().match(/^法商法國巴黎人壽(.+?)變額年金保險$/);
  return m && !/外幣/.test(m[1]) ? m[1].trim() : undefined;
}

export interface Discovery {
  /** 自動加入的保單（完整列出） */
  added: (ProductConfig & { seriesName: string })[];
  /** 官網列出、但找不到含類全委的變額年金保險的商品名稱 */
  skipped: string[];
}

/**
 * 比對官網商品清單與掃描到的保單頁：清單上有、目前沒抓、且其變額年金保險含 DMA 的商品自動加入。
 * known 為目前已有的商品名稱。
 */
export function discoverProducts(names: string[], pages: ProductPage[], known: Set<string>): Discovery {
  const norm = (s: string) => s.replace(/\s/g, '');
  const knownNorm = new Set([...known].map(norm));
  const byName = new Map<string, ProductPage>();
  // 同名的變額年金保險有多張時（例如改版），取代號最大、也就是最新的那張
  for (const p of [...pages].sort((a, b) => a.code.localeCompare(b.code))) {
    const n = annuityName(p.title);
    if (n && p.funds.length) byName.set(norm(n), p);
    else if (n && !byName.has(norm(n))) byName.set(norm(n), p);
  }
  const added: Discovery['added'] = [];
  const skipped: string[] = [];
  for (const name of names) {
    if (knownNorm.has(norm(name))) continue;
    const page = byName.get(norm(name));
    if (page?.funds.length) added.push({ code: page.code, seriesName: name, complete: true });
    else skipped.push(name);
  }
  return { added, skipped };
}

export function formatDiscovery(d: Discovery, pages: Map<string, ProductPage>): string[] {
  const out: string[] = [];
  if (d.added.length)
    out.push(
      [
        '🆕官網新商品（已自動加入，完整列出）',
        ...d.added.map((p) => `《${p.seriesName}》${pages.get(p.code)?.funds.length ?? 0} 檔`),
      ].join('\n'),
    );
  if (d.skipped.length)
    out.push(`ℹ️官網商品沒有類全委，未加入：${d.skipped.join('、')}`);
  return out;
}

export function formatUnlisted(items: UnlistedProduct[]): string[] {
  if (!items.length) return [];
  return [
    [
      '🔍每週掃描：以下保單不在清單內，含有目前沒抓的 DMA',
      ...list(items.map((p) => `${p.code} ${p.title}（${p.newCodes.length} 檔：${p.newCodes.slice(0, 5).join('、')}${p.newCodes.length > 5 ? '…' : ''}）`)),
      '要加入的話，把保單代號告訴我。',
    ].join('\n'),
  ];
}
