import type { Me, Subs } from './types';

/**
 * 整個商品訂閱裡移除單一標的（比爾 2026/12/18）：記在 excluded（商品 → 代號），商品照樣算整個訂閱，
 * 之後新上架的標的照樣自動加入。跟後端 src/core/subs.ts 同規則，後端存檔時會再整理一次。
 */
export const baseSubs = (me: Me): Subs => ({ codes: me.codes, series: me.series, placement: me.placement, excluded: me.excluded ?? {} });

/** 這檔被哪些已訂閱的整個商品涵蓋（扣掉移除的） */
export function coveringProducts(me: Me, products: string[], code: string): string[] {
  return products.filter((p) => me.series.includes(p) && !(me.excluded?.[p] ?? []).includes(code));
}

/** 這組被哪些已訂閱的整個商品記在移除清單裡（加回後就由那些商品涵蓋） */
export function restoredFrom(b: Subs, group: string[]): string[] {
  return Object.entries(b.excluded ?? {})
    .filter(([p, cs]) => b.series.includes(p) && cs.some((c) => group.includes(c)))
    .map(([p]) => p);
}

/** 加回：從移除清單拿掉這組；給 only 就只動那個商品（同時訂兩個重疊商品時，在 A 底下加回不影響 B） */
export function addBack(b: Subs, group: string[], only?: string): Subs {
  const excluded: Record<string, string[]> = {};
  for (const [p, cs] of Object.entries(b.excluded ?? {})) {
    const left = only && p !== only ? cs : cs.filter((c) => !group.includes(c));
    if (left.length) excluded[p] = left;
  }
  return { ...b, excluded };
}

/** 訂閱一組：之前從整個商品移除過的就只加回（由商品涵蓋，不另記單檔，免得取消商品時留下來）；否則記成單檔訂閱 */
export function subscribeGroup(b: Subs, group: string[]): Subs {
  const a = addBack(b, group);
  if (restoredFrom(b, group).length) return a;
  return { ...a, codes: [...a.codes, ...group.filter((c) => !a.codes.includes(c))] };
}

/** 移除一組：拿掉單檔訂閱與商品設定；在 products（已訂閱的整個商品）裡記進移除清單 */
export function removeGroup(b: Subs, group: string[], products: string[]): Subs {
  const excluded = { ...(b.excluded ?? {}) };
  for (const p of products.filter((x) => b.series.includes(x))) excluded[p] = [...new Set([...(excluded[p] ?? []), ...group])].sort();
  const placement = Object.fromEntries(Object.entries(b.placement).filter(([k]) => !group.includes(k)));
  return { ...b, codes: b.codes.filter((c) => !group.includes(c)), placement, excluded };
}

/** 訂閱或取消整個商品：那個商品的移除清單一併清掉 */
export function clearExcluded(b: Subs, product: string): Subs {
  return { ...b, excluded: Object.fromEntries(Object.entries(b.excluded ?? {}).filter(([k]) => k !== product)) };
}
