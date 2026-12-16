import type { FundDetail, FundPerf, Me, Subs } from './types';

/** 帶正負號的數字：+0.03、-0.05、0.00 */
export function signed(n: number, digits = 2): string {
  const s = Math.abs(n).toFixed(digits);
  if (Number(s) === 0) return s;
  return `${n > 0 ? '+' : '-'}${s}`;
}

/** 績效百分比：+4.61%（官網數字已是百分比） */
export const pct = (n: number) => `${signed(n)}%`;

/** 漲綠跌紅，0 灰（LIFF-DESIGN §2） */
export function tone(n: number | null | undefined): 'up' | 'down' | 'flat' {
  if (n == null || Number(Math.abs(n).toFixed(6)) === 0) return 'flat';
  return n > 0 ? 'up' : 'down';
}

/**
 * 績效期間的顯示順序：config.perfPeriods 有列的排前面，其餘照官網表頭順序接在後面，
 * 官網多了新期間也不會漏掉。
 */
export function periodOrder(perf: FundPerf, preferred: string[]): string[] {
  const keys = [...new Set([...Object.keys(perf.withDist), ...Object.keys(perf.withoutDist)])];
  return [...preferred.filter((p) => keys.includes(p)), ...keys.filter((k) => !preferred.includes(k))];
}

/** 單檔頁摘要卡只放一年、成立以來（LIFF-DESIGN §5.11a）；官網沒有的期間略過。 */
export const SUMMARY_PERIODS = ['一年', '成立以來'];

/** 同組代號的績效是否完全一樣（一樣就不用切換器）。沒有資料的代號不算。 */
export function perfsDiffer(fund: FundDetail): boolean {
  const list = fund.group.map((c) => fund.perfs[c]).filter((p): p is FundPerf => !!p);
  const key = (p: FundPerf) => JSON.stringify([p.withDist, p.withoutDist]);
  return list.some((p) => key(p) !== key(list[0]));
}

/** 要顯示哪個代號的績效：指定的代號有資料就用它，否則用同組第一個有資料的。 */
export function perfCode(fund: FundDetail, wanted: string): string | null {
  if (fund.perfs[wanted]) return wanted;
  return fund.group.find((c) => fund.perfs[c]) ?? null;
}

/** 當次撥回：同組第一個有撥回資料的代號（月撥現等）；累積型沒有。 */
export function distOf(fund: FundDetail): { code: string; variant: string; amount: number; baseDate: string; baseNav: number; rate: number } | null {
  const order = [fund.code, ...fund.group.filter((c) => c !== fund.code)];
  for (const c of order) {
    const d = fund.perfs[c]?.dist;
    if (d && d.baseNav > 0) {
      const variant = fund.variants.find((v) => v.code === c)?.variant ?? '';
      // 比爾指定算法：撥回金額 ÷ 基準日淨值（SPEC §0.1）
      return { code: c, variant, amount: d.amount, baseDate: d.baseDate, baseNav: d.baseNav, rate: (d.amount / d.baseNav) * 100 };
    }
  }
  return null;
}

/** 整組都是累積型時沒有撥回，不顯示撥回卡。 */
export const hasDistribution = (fund: FundDetail) => fund.variants.some((v) => !v.variant.includes('累積'));

/** 淨值紀錄加上與前一筆的差（history 由新到舊）。 */
export function navRows(history: FundDetail['history']) {
  return history.map((h, i) => {
    const prev = history[i + 1];
    return { date: h.date, nav: h.nav, diff: prev ? +(h.nav - prev.nav).toFixed(6) : null };
  });
}

/** 淨值數字照官網的小數位數顯示（至少兩位）。 */
export function navText(n: number, ref?: string | null): string {
  const digits = Math.max(2, ref?.split('.')[1]?.length ?? 0, String(n).split('.')[1]?.length ?? 0);
  return n.toFixed(Math.min(digits, 4));
}

export type SubState = 'none' | 'single' | 'whole';

/** single = 單檔訂閱；whole = 只因整個商品訂閱而出現；none = 沒訂閱。 */
export function subState(me: Me | null, fund: FundDetail): SubState {
  if (!me) return 'none';
  if (fund.group.some((c) => me.codes.includes(c))) return 'single';
  return me.groups.some((g) => g.rows.some((r) => r.codes.includes(fund.code))) ? 'whole' : 'none';
}

/** 這檔目前排在哪個商品底下（我的標的的分組名）。 */
export function currentProduct(me: Me | null, fund: FundDetail): string {
  const g = me?.groups.find((x) => x.rows.some((r) => r.codes.includes(fund.code)));
  return g?.name ?? me?.placement[fund.group[0]] ?? fund.primarySeries;
}

const base = (me: Me): Subs => ({ codes: me.codes, series: me.series, placement: me.placement });

/** 訂閱整組（跟文字指令「訂閱 DMA112」一樣，同組代號一起）。 */
export function withFund(me: Me, fund: FundDetail): Subs {
  const b = base(me);
  return { ...b, codes: [...b.codes, ...fund.group.filter((c) => !b.codes.includes(c))] };
}

/** 取消整組，並清掉這組的商品設定。 */
export function withoutFund(me: Me, fund: FundDetail): Subs {
  const b = base(me);
  const placement = Object.fromEntries(Object.entries(b.placement).filter(([k]) => !fund.group.includes(k)));
  return { ...b, codes: b.codes.filter((c) => !fund.group.includes(c)), placement };
}

/** 選擇排在哪個商品底下（placement 以同組第一個代號為鍵，跟文字指令「放在」一致）。 */
export function withPlacement(me: Me, fund: FundDetail, product: string): Subs {
  const b = base(me);
  return { ...b, placement: { ...b.placement, [fund.group[0]]: product } };
}

/** 代號列：DMA112 月撥現｜DMA113 轉投入｜美元 */
export function kicker(fund: FundDetail): string {
  const codes = fund.variants.map((v) => `${v.code} ${v.variant}`.trim());
  return [...codes, fund.currency].filter(Boolean).join('｜');
}
