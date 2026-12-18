import { baseSubs, clearExcluded, coveringProducts, removeGroup, subscribeGroup } from './subs';
import type { FundProfile, AlertItem, AlertSetting, FundDetail, FundPerf, Me, Subs } from './types';

/** 帶正負號的數字：+0.03、-0.05、0.00 */
export function signed(n: number, digits = 2): string {
  const s = Math.abs(n).toFixed(digits);
  if (Number(s) === 0) return s;
  return `${n > 0 ? '+' : '-'}${s}`;
}

/** 績效百分比：+4.61%（官網數字已是百分比） */
export const pct = (n: number) => `${signed(n)}%`;

/** 漲綠跌紅，0 灰（LIFF-DESIGN §2）。digits 跟顯示的小數位數一致，避免「0.00」卻帶漲跌色。 */
export function tone(n: number | null | undefined, digits = 2): 'up' | 'down' | 'flat' {
  if (n == null || Number(Math.abs(n).toFixed(digits)) === 0) return 'flat';
  return n > 0 ? 'up' : 'down';
}

/** 淨值與漲跌共用的小數位數：官網淨值字串的位數，至少 2、最多 4。 */
export function navDigits(ref?: string | null, n?: number): number {
  const fromRef = ref?.split('.')[1]?.length ?? 0;
  const fromNum = n == null ? 0 : (String(n).split('.')[1]?.length ?? 0);
  return Math.min(4, Math.max(2, fromRef, fromNum));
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

const perfKey = (p: FundPerf) => JSON.stringify([p.withDist, p.withoutDist]);

/** 同組代號的績效是否不一樣（不一樣才放切換器）。沒有資料的代號不算。 */
export function perfsDiffer(fund: FundDetail): boolean {
  const list = fund.group.map((c) => fund.perfs[c]).filter((p): p is FundPerf => !!p);
  return list.some((p) => perfKey(p) !== perfKey(list[0]));
}

/** 同組每個代號都有績效且完全相同時，回傳撥回方式名稱；有缺資料或不同時回傳 null（不能說「相同」）。 */
export function samePerfVariants(fund: FundDetail): string[] | null {
  if (fund.group.length < 2) return null;
  const list = fund.group.map((c) => fund.perfs[c]);
  if (list.some((p) => !p) || perfsDiffer(fund)) return null;
  return fund.variants.map((v) => v.variant || v.code);
}

/** 摘要卡的期間：一年、成立以來；新帳戶兩個都沒有時，改用官網的前兩個期間。 */
export function summaryPeriods(perf: FundPerf): string[] {
  const has = (p: string) => perf.withDist[p] != null || perf.withoutDist[p] != null;
  const want = SUMMARY_PERIODS.filter(has);
  return want.length ? want : periodOrder(perf, []).slice(0, 2);
}

/** 要顯示哪個代號的績效：指定的代號有資料就用它，否則用同組第一個有資料的。 */
export function perfCode(fund: FundDetail, wanted: string): string | null {
  if (fund.perfs[wanted]) return wanted;
  return fund.group.find((c) => fund.perfs[c]) ?? null;
}

export interface DistView {
  code: string;
  variant: string;
  amount: number;
  baseDate: string;
  baseNav: number | null;
  /** 「基準日淨值」或「撥回日淨值」（舊帳戶，照官網撥回公告） */
  navLabel: string;
  /** 百分比；基準日淨值還沒有時為 null（畫面顯示「—」加「基準日淨值待更新」，計畫 PR 2） */
  rate: number | null;
}

/** 當次撥回：從目前代號開始，同組第一個有撥回資料的代號（月撥現等）；累積型沒有。 */
export function distOf(fund: FundDetail): DistView | null {
  const order = [fund.code, ...fund.group.filter((c) => c !== fund.code)];
  for (const c of order) {
    const d = fund.perfs[c]?.dist;
    if (d && d.baseDate) {
      const variant = fund.variants.find((v) => v.code === c)?.variant ?? '';
      const baseNav = d.baseNav && d.baseNav > 0 ? d.baseNav : null;
      const navLabel = d.navBasis === 'payDate' ? '撥回日淨值' : '基準日淨值';
      // 撥回金額 ÷ 官網撥回公告上的淨值（SPEC §0.1；舊帳戶是撥回日淨值，比爾 12/16 決定照官網）
      return { code: c, variant, amount: d.amount, baseDate: d.baseDate, baseNav, navLabel, rate: baseNav ? (d.amount / baseNav) * 100 : null };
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
export const navText = (n: number, ref?: string | null) => n.toFixed(navDigits(ref, n));

export type SubState = 'none' | 'single' | 'whole';

/**
 * whole = 被整個商品訂閱涵蓋；single = 單檔訂閱；none = 沒訂閱。
 * 跟後端 buildSubscriptionLines 同規則：整個商品涵蓋時優先，單檔訂閱和 placement 都不作用，
 * 所以先判斷 whole。不看 me.groups，當天缺淨值而沒列出的帳戶也不會誤判成沒訂閱。
 */
export function subState(me: Me | null, fund: FundDetail): SubState {
  if (!me) return 'none';
  if (coveringProducts(me, fund.products, fund.code).length) return 'whole';
  if (fund.group.some((c) => me.codes.includes(c))) return 'single';
  return 'none';
}

/** 這檔目前排在哪個商品底下（跟我的標的分組一致）。 */
export function currentProduct(me: Me | null, fund: FundDetail): string {
  const g = me?.groups.find((x) => x.rows.some((r) => r.codes.includes(fund.code)));
  if (g) return g.name;
  const whole = me ? coveringProducts(me, fund.products, fund.code)[0] : undefined;
  if (whole) return whole;
  const want = me?.placement[fund.group[0]];
  return want && fund.products.includes(want) ? want : fund.primarySeries;
}

const base = baseSubs;

/** 訂閱整組（跟文字指令「訂閱 DMA112」一樣，同組代號一起）；之前從整個商品移除過的一併加回。 */
export function withFund(me: Me, fund: FundDetail): Subs {
  return subscribeGroup(base(me), fund.group);
}

/** 取消整組，並清掉這組的商品設定；整個商品訂閱涵蓋的，記進那些商品的移除清單。 */
export function withoutFund(me: Me, fund: FundDetail): Subs {
  return removeGroup(base(me), fund.group, coveringProducts(me, fund.products, fund.code));
}

/** 取消整個商品（連同它的移除清單） */
export function withoutProduct(me: Me, product: string): Subs {
  const b = clearExcluded(base(me), product);
  return { ...b, series: b.series.filter((s) => s !== product) };
}

/** 選擇排在哪個商品底下（placement 以同組第一個代號為鍵，跟文字指令「放在」一致）。 */
export function withPlacement(me: Me, fund: FundDetail, product: string): Subs {
  const b = base(me);
  return { ...b, placement: { ...b.placement, [fund.group[0]]: product } };
}

/** 代號列：DMA112 月撥現｜DMA113 轉投入｜美元 */
export function kicker(fund: FundDetail): string {
  const codes = fund.variants.map((v) => `${v.code} ${v.variant}`.trim());
  return [...codes, fund.currency, fund.rr].filter(Boolean).join('｜');
}

export interface ProfileRow {
  label: string;
  value: string;
  /** 這一列第一次引用的註，列在欄位下方 */
  notes: { num: string; text: string; tables: { rows: string[][] }[] }[];
  /** 前面已經列過的註，只寫「見註 N」 */
  seeAlso: string[];
}

/** 帳戶頁欄位放前面的順序；其他照帳戶頁原本的順序 */
const BASIC_FIRST = ['受委託投資管理公司', '成立日期', '經理人'];
/** 帳戶頁和 PDF 重複的欄位，只留 PDF 的寫法 */
const BASIC_SKIP = new Set(['委託投資種類', '委託投資範圍', '計價幣別', '管理費(%)', '保管費', '風險報酬等級', '標的類型']);

/**
 * 帳戶基本資料子頁的列（SPEC §3.10）：先列帳戶頁的投信、成立日期、經理人，再照 PDF 順序列欄位。
 * 註列在第一個引用它的欄位下方，之後引用同一個註的欄位寫「見註 N」；沒被引用的註不列。
 */
export function profileRows(profile: FundProfile): ProfileRow[] {
  const basic = Object.entries(profile.basic)
    .filter(([k]) => !BASIC_SKIP.has(k))
    .sort(([a], [b]) => rank(a) - rank(b));
  const shown = new Set<string>();
  const rows: ProfileRow[] = basic.map(([label, value]) => ({ label, value, notes: [], seeAlso: [] }));
  for (const [label, value] of Object.entries(profile.fields)) {
    const nums = Object.entries(profile.notes)
      .filter(([, n]) => n.refBy.includes(label))
      .map(([k]) => k)
      .sort((a, b) => Number(a) - Number(b));
    const row: ProfileRow = { label, value, notes: [], seeAlso: [] };
    for (const n of nums) {
      if (shown.has(n)) row.seeAlso.push(n);
      else {
        shown.add(n);
        row.notes.push({ num: n, text: profile.notes[n].text, tables: profile.notes[n].tables ?? [] });
      }
    }
    rows.push(row);
  }
  return rows;
}

function rank(k: string): number {
  const i = BASIC_FIRST.indexOf(k);
  return i < 0 ? BASIC_FIRST.length : i;
}

/** 單檔頁摘要卡顯示的幾列：投信、成立日期、投資類型、投資區域（有幾列放幾列） */
export function profileSummary(profile: FundProfile): { label: string; value: string }[] {
  const pick = (k: string, from: Record<string, string>) => (from[k] ? [{ label: k, value: from[k] }] : []);
  return [
    ...pick('受委託投資管理公司', profile.basic),
    ...pick('成立日期', profile.basic),
    ...pick('投資類型', profile.fields),
    ...pick('投資區域', profile.fields),
  ].map((r) => ({ ...r, value: r.value.replace(/[（(]\s*註[^）)]*[）)]/g, '').trim() }));
}

/** 這檔目前的到價提醒門檻（提醒存在組頭，例如 DMA113 的頁面看 DMA112）。 */
export function alertSettingOf(me: Me | null, fund: FundDetail): AlertSetting {
  const head = fund.group[0] ?? fund.code;
  const find = (type: AlertItem['type']) => me?.alerts.find((a) => a.code === head && a.type === type)?.threshold ?? null;
  return { above: find('navAbove'), below: find('navBelow') };
}

/** 設定列右邊的摘要，例如「高於 10.2・低於 9.5」 */
export function alertSummary(s: AlertSetting): string {
  const parts = [s.above != null && `高於 ${s.above}`, s.below != null && `低於 ${s.below}`].filter(Boolean);
  return parts.length ? parts.join('・') : '未設定';
}

/**
 * 輸入框的文字轉門檻：空白 = 不提醒（null）；不合法時回傳錯誤訊息。
 * 規則跟後端一致：大於 0、最多 4 位小數、高於要比低於大。
 */
export function parseAlertForm(aboveText: string, belowText: string): AlertSetting | string {
  const one = (t: string, label: string): number | null | string => {
    const v = t.trim();
    if (!v) return null;
    if (!/^\d+(\.\d{1,4})?$/.test(v) || Number(v) <= 0) return `「${label}」請填大於 0 的數字，最多 4 位小數`;
    return Number(v);
  };
  const above = one(aboveText, '高於');
  if (typeof above === 'string') return above;
  const below = one(belowText, '低於');
  if (typeof below === 'string') return below;
  if (above != null && below != null && above <= below) return '「高於」要比「低於」大';
  return { above, below };
}
