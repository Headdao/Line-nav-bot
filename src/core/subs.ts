import { siblings, type Catalog, type Subscription } from './report.js';

/**
 * 訂閱的增減（比爾 2026/12/18）：整個商品訂閱裡也能移除單一標的，記在 excluded，商品照樣算整個訂閱、
 * 之後新上架的標的照樣自動加入。文字指令與 LIFF（PUT /api/me/subs 之前在前端算）規則一致。
 */

/** 這檔在哪些「已訂閱的整個商品」裡 */
export function wholeSeriesOf(catalog: Catalog, sub: Subscription, code: string): string[] {
  return catalog.series.filter((s) => s.complete && sub.series.includes(s.name) && s.codes.includes(code)).map((s) => s.name);
}

/**
 * 移除一檔（同組代號一起）：拿掉單檔訂閱與商品設定；在已訂閱的整個商品裡則記進 excluded。
 * only 指定時只從那個商品移除（我的標的的某一組）。
 */
export function removeFund(catalog: Catalog, sub: Subscription, code: string, only?: string): { sub: Subscription; single: boolean; from: string[] } {
  const group = catalog.funds.has(code) ? siblings(catalog, code) : [code];
  const drop = new Set(group);
  const codes = sub.codes.filter((c) => !drop.has(c));
  const placement = Object.fromEntries(Object.entries(sub.placement ?? {}).filter(([k]) => !drop.has(k)));
  const from = wholeSeriesOf(catalog, sub, group[0]).filter((s) => (only ? s === only : true) && !(sub.excluded?.[s] ?? []).includes(group[0]));
  const excluded = { ...(sub.excluded ?? {}) };
  for (const s of from) excluded[s] = [...new Set([...(excluded[s] ?? []), ...group])].sort();
  return { sub: { ...sub, codes, placement, excluded }, single: codes.length !== sub.codes.length, from };
}

/** 加回（訂閱時也一樣）：從每個商品的 excluded 拿掉這組；回傳加回的商品名稱 */
export function unexclude(catalog: Catalog, sub: Subscription, code: string): { sub: Subscription; restored: string[] } {
  const group = new Set(catalog.funds.has(code) ? siblings(catalog, code) : [code]);
  const restored: string[] = [];
  const excluded: Record<string, string[]> = {};
  for (const [s, cs] of Object.entries(sub.excluded ?? {})) {
    const left = cs.filter((c) => !group.has(c));
    if (left.length !== cs.length) restored.push(s);
    if (left.length) excluded[s] = left;
  }
  return { sub: { ...sub, excluded }, restored };
}

/** 只留已訂閱的整個商品、還在該商品裡的代號（同組補齊）；空的商品拿掉 */
export function normalizeExcluded(catalog: Catalog, series: string[], excluded: Record<string, string[]> | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [name, cs] of Object.entries(excluded ?? {})) {
    const s = catalog.series.find((x) => x.complete && x.name === name);
    if (!s || !series.includes(name) || !Array.isArray(cs)) continue;
    const codes = [...new Set(cs.map((c) => String(c).toUpperCase()).filter((c) => s.codes.includes(c)).flatMap((c) => siblings(catalog, c)))]
      .filter((c) => s.codes.includes(c))
      .sort();
    if (codes.length) out[name] = codes;
  }
  return out;
}
