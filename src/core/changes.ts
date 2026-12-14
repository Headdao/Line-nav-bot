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

/**
 * 掃描官網保單代號區間，找出不在保單清單內、且含有目前目錄沒有的 DMA 的保單。
 */
export async function scanUnlisted(
  fetchProduct: (code: string) => Promise<ProductPage>,
  products: ProductConfig[],
  catalog: Catalog,
  { from = 1, to = 150, concurrency = 4 } = {},
): Promise<UnlistedProduct[]> {
  const listed = new Set(products.map((p) => p.code.toUpperCase()));
  const queue = Array.from({ length: to - from + 1 }, (_, i) => `UA${String(from + i).padStart(4, '0')}`).filter(
    (c) => !listed.has(c),
  );
  const found: UnlistedProduct[] = [];
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (let code = queue.shift(); code; code = queue.shift()) {
        try {
          const page = await fetchProduct(code);
          const newCodes = page.funds.map((f) => f.code).filter((c) => !catalog.funds.has(c));
          if (newCodes.length) found.push({ code, title: page.title, newCodes: [...new Set(newCodes)].sort(), total: page.funds.length });
        } catch {
          // 不存在或暫時失敗的保單頁略過
        }
      }
    }),
  );
  return found.sort((a, b) => a.code.localeCompare(b.code));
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
