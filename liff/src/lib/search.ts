import { baseSubs, clearExcluded, coveringProducts, subscribeGroup } from './subs';
import type { FundList, FundSummary, Me, ProductInfo, Subs } from './types';

/** 同組代號只列一次，一律用同組第一個代號（group[0]）那筆，跟 searchFunds 一致，不受清單順序影響。 */
export function heads(list: FundSummary[]): FundSummary[] {
  const byCode = new Map(list.map((f) => [f.code, f]));
  const out = new Map<string, FundSummary>();
  for (const f of list) {
    const k = f.group[0] ?? f.code;
    if (!out.has(k)) out.set(k, byCode.get(k) ?? f);
  }
  return [...out.values()].sort((a, b) => a.code.localeCompare(b.code));
}

/** 搜尋字串正規化：全形轉半形、去空白、小寫。「dma 112」「112」都能找到 DMA112。 */
export function normalize(s: string): string {
  return s
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, '')
    .toLowerCase();
}

/** 依名稱、代號、投信、商品名搜尋；回傳同組只列一次的結果，依代號排序。 */
export function searchFunds(data: FundList, query: string): FundSummary[] {
  const q = normalize(query);
  if (!q) return [];
  const code = /^(?:dma)?(\d{1,3})$/.exec(q);
  // 商品名以商品清單為準（不只靠每檔帶的 series），商品裡有的帳戶都算
  const inProducts = new Map<string, string[]>();
  for (const s of data.series) for (const c of s.codes) inProducts.set(c, [...(inProducts.get(c) ?? []), s.name]);
  const hit = (f: FundSummary) => {
    if (code) return f.group.some((c) => c === `DMA${code[1].padStart(3, '0')}` || (code[1].length >= 2 && c.endsWith(code[1])));
    const products = f.group.flatMap((c) => inProducts.get(c) ?? []);
    const hay = normalize([f.name, f.rawName, f.manager ?? '', ...f.series, ...products, ...f.group].join(' '));
    return hay.includes(q);
  };
  const byHead = new Map(data.funds.map((f) => [f.code, f]));
  const found = new Set(data.funds.filter(hit).map((f) => f.group[0] ?? f.code));
  return [...found].sort().map((c) => byHead.get(c)!).filter(Boolean);
}

/** 名稱符合的商品（打代號時不比對） */
export function searchProducts(data: FundList, query: string): ProductInfo[] {
  const q = normalize(query);
  if (!q || /^(?:dma)?\d{1,3}$/.test(q)) return [];
  return data.series.filter((s) => normalize(s.name).includes(q));
}

/** 某商品裡的帳戶（同組只列一次）。 */
export function productFunds(data: FundList, product: ProductInfo): FundSummary[] {
  const set = new Set(product.codes);
  return heads(data.funds.filter((f) => set.has(f.code)));
}

export type RowState = 'none' | 'single' | 'whole';

/** 跟單檔頁同規則：整個商品訂閱涵蓋優先，再看單檔訂閱。 */
export function rowState(me: Me | null, f: FundSummary, products: ProductInfo[]): RowState {
  if (!me) return 'none';
  const covering = products.filter((p) => p.complete && p.codes.includes(f.code) && coveringProducts(me, [p.name], f.code).length);
  if (covering.length) return 'whole';
  return f.group.some((c) => me.codes.includes(c)) ? 'single' : 'none';
}

const base = baseSubs;

export function toggleFund(me: Me, f: FundSummary, on: boolean): Subs {
  const b = base(me);
  if (on) return subscribeGroup(b, f.group);
  const placement = Object.fromEntries(Object.entries(b.placement).filter(([k]) => !f.group.includes(k)));
  return { ...b, codes: b.codes.filter((c) => !f.group.includes(c)), placement };
}

export function toggleProduct(me: Me, name: string, on: boolean): Subs {
  const b = clearExcluded(base(me), name);
  return { ...b, series: on ? [...b.series.filter((s) => s !== name), name] : b.series.filter((s) => s !== name) };
}
