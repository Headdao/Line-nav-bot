/**
 * 帳戶月報（計畫 PR 11、SPEC §3.11）：只解析聚焦清單的帳戶。
 *
 * 月報在 cardif.moneydj.com/SaveFile/McpDoc/{代號}-2.pdf，網址固定，每月中旬就地覆蓋成上個月的資料，拿不到舊期。
 * 這裡只放月報上「照抄」的數字；標示（辣度、保存方式、過敏原、特色徽章）由計畫 PR 12 的規則表產生。
 */

import type { Catalog } from './report.js';
import type { FundInfo } from './types.js';

/** 月報解析結果：月報上直接寫的資料，原文照存，不估算 */
export interface MonthlyReport {
  /** 資料日期 YYYY/MM/DD（月底） */
  reportDate: string;
  /** 帳戶全名（月報標題） */
  title?: string;
  /** 代操投信 */
  manager?: string;
  /** 經理人 */
  fundManager?: string;
  custodian?: string;
  inception?: string;
  currency?: string;
  /** 帳戶淨值（原文） */
  nav?: string;
  /** 帳戶規模（原文，含幣別） */
  aum?: string;
  /** 資產配置，依月報上的順序 */
  allocation: { name: string; pct: number }[];
  /** 前幾大持股 */
  holdings: { name: string; pct: number }[];
  /** 近 12 個月撥回：月份 YYYY/MM、每單位金額、可分配淨利與本金的比例（貝萊德才有）；雙週撥現另記基準日 date */
  dists: { month: string; date?: string; amount: string; profitPct?: number; principalPct?: number }[];
  /**
   * 撥回組成表：最近 12 個有撥回的月份，本金占撥回金額的百分比（由新到舊；同月多次撥回取最高的一次）。
   * 台新、富達、安聯、復華在第 2 頁以後；貝萊德的在 dists 裡。沒有這張表（累積型、讀不到）時不填，不當成 0。
   */
  capital?: { month: string; principalPct: number }[];
  /** 一年年化波動度（%） */
  vol1y?: number;
  /** 績效（期間 → 原文） */
  perf?: Record<string, string>;
  /** 其他月報欄位（欄位名 → 原文），供 PR 12 規則表與比對用 */
  fields?: Record<string, string>;
  /** 月報版面（依投信） */
  house?: string;
  /** 資產配置是由圓餅圖的數字大小對圖例推得（貝萊德），不是表格直接寫的 */
  allocationFromChart?: boolean;
  /** 月報的資產配置只有圖片（中國信託）：讀不到不通知，標示請看原檔 */
  allocationInImage?: boolean;
}

/** 存在 labels/{account}.monthly 的一筆月報，含來源與檢查資訊 */
export interface StoredMonthly {
  account: string;
  codes: string[];
  report: MonthlyReport;
  pdfUrl: string;
  pdfHash: string;
  /** 解析日期 YYYY-MM-DD */
  parsedAt: string;
  /** 同帳戶每個代號各自的月報（規模各級別不同，比爾 2026/12/17）；依 codes 順序，讀不到的代號不列 */
  classes?: MonthlyClass[];
}

export interface MonthlyClass {
  code: string;
  aum?: string;
  reportDate: string;
  pdfUrl: string;
  /** 單檔查詢「配置、亮點、留意」用的數字，各級別各讀各的月報（N 級別跟原級別不同） */
  facts?: MonthlyFacts;
}

/** 月報裡給單檔查詢用的重點數字（core/highlights.ts） */
export interface MonthlyFacts {
  reportDate: string;
  /** 配置一行；月報只有圖片時不填 */
  allocation?: string;
  equity: number;
  bond: number;
  multi: number;
  taiwan: number;
  /** 撥回含本金的月數，與撥回組成表列出的月數（最多 12）；沒有表時不填 */
  capitalMonths?: number;
  capitalOf?: number;
}

/** 聚焦清單的起始 8 檔（比爾 2026/12/16，沿用示意稿）；以帳戶代表代號記 */
export const DEFAULT_FOCUS = ['DMA083', 'DMA052', 'DMA124', 'DMA112', 'DMA100', 'DMA101', 'DMA071', 'DMA103'];

/** 月報 PDF 網址 */
export const monthlyUrl = (code: string) => `https://cardif.moneydj.com/SaveFile/McpDoc/${code.toUpperCase()}-2.pdf`;

/** 上個月的年月 YYYY/MM（date 為 YYYY-MM-DD） */
export function previousMonth(date: string): string {
  const [y, m] = date.split('-').map(Number);
  return m === 1 ? `${y - 1}/12` : `${y}/${String(m - 1).padStart(2, '0')}`;
}

/**
 * 這個帳戶今天要不要抓月報：每月 15 日以後，手上的月報還不是上個月的就抓。
 * 抓到同一份（雜湊沒變）也算沒更新，明天再試，直到月底。
 */
/** 同帳戶其他代號的月報比代表代號舊（晚一天換檔）：之後每天再讀一次，直到跟上 */
export function classesStale(m: StoredMonthly | undefined): boolean {
  return !!m?.classes?.some((c) => c.reportDate < m.report.reportDate);
}

/** 舊格式：還沒有單檔查詢要的重點數字（facts），重讀一次補上 */
export function classesOutdated(m: StoredMonthly | undefined): boolean {
  return !!m && (!m.classes || m.classes.some((c) => !c.facts));
}

export function monthlyDue(prev: StoredMonthly | undefined, date: string): boolean {
  if (Number(date.slice(8, 10)) < 15) return false;
  return !prev || prev.report.reportDate.slice(0, 7) < previousMonth(date);
}

const pp = (n: number) => `${n.toFixed(1)}%`;

/** 辣度門檻（一年波動度 %）：7 以下不辣、7–10 小辣、10–18 中辣、18 以上大辣（SPEC §3.11.2） */
export const SPICE_LEVELS = [
  { max: 7, spice: '不辣' },
  { max: 10, spice: '小辣' },
  { max: 18, spice: '中辣' },
  { max: Infinity, spice: '大辣' },
] as const;
export type Spice = (typeof SPICE_LEVELS)[number]['spice'];

export function spiceOf(vol: number | undefined): Spice | undefined {
  if (vol == null) return undefined;
  return SPICE_LEVELS.find((l) => vol < l.max)!.spice;
}

/**
 * 新舊月報的差異，給比爾的速報用（SPEC §3.11.3）。只列有意義的變化：
 * 規模、波動度、資產配置變動 ≥ 5 個百分點、近 12 個月撥回含本金月數、新出現或消失的配置類別。
 */
export function diffMonthly(name: string, prev: MonthlyReport | undefined, next: MonthlyReport): string | undefined {
  const month = next.reportDate.slice(0, 7);
  if (!prev) return `📊 ${name} 月報（${month}）已讀入。`;
  const parts: string[] = [];
  if (prev.aum !== next.aum && next.aum) parts.push(`規模 ${prev.aum ?? '—'} → ${next.aum}`);
  if (next.vol1y != null && (prev.vol1y == null || pp(prev.vol1y) !== pp(next.vol1y))) parts.push(`一年波動 ${prev.vol1y != null ? pp(prev.vol1y) : '—'} → ${pp(next.vol1y)}`);
  const [s0, s1] = [spiceOf(prev.vol1y), spiceOf(next.vol1y)];
  if (s1 && s0 !== s1) parts.push(`辣度 ${s0 ?? '—'} → ${s1}`);
  const before = new Map(prev.allocation.map((a) => [a.name, a.pct]));
  const after = new Map(next.allocation.map((a) => [a.name, a.pct]));
  for (const [k, v] of after) {
    const o = before.get(k);
    if (o == null) parts.push(`新增配置 ${k} ${pp(v)}`);
    else if (Math.abs(v - o) >= 5) parts.push(`${k} ${pp(o)} → ${pp(v)}`);
  }
  for (const [k, v] of before) if (!after.has(k)) parts.push(`配置 ${k}（原 ${pp(v)}）不見了`);
  const cap = (r: MonthlyReport) => capitalDistMonths(r);
  if (cap(prev) !== cap(next)) parts.push(`近 12 個月撥回含本金 ${cap(prev)} → ${cap(next)} 個月`);
  return `📊 ${name} 月報（${month}）${parts.length ? '：' + parts.join('；') : '已更新，主要數字沒有明顯變化。'}`;
}

/**
 * 同一個帳戶的全部代號：投信、帳戶名、尾碼、幣別相同的都算（含累積、N 類型，跟速報合併行的 siblings 不同），
 * 代表代號排第一，其餘依代號排序。
 */
export function accountCodes(catalog: Catalog, code: string): string[] {
  const f = catalog.funds.get(code);
  if (!f) return [];
  const key = (x: FundInfo) => [x.manager, x.account, x.suffix, x.currency].join('|');
  const rest = [...catalog.funds.values()].filter((x) => x.code !== code && key(x) === key(f)).map((x) => x.code).sort();
  return [code, ...rest];
}

/** 成立滿一年才會有一年波動度（成立日讀不到時當成應該要有） */
export function volExpected(r: MonthlyReport): boolean {
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(r.inception ?? '');
  if (!m) return true;
  const [y, mo, d] = r.reportDate.split('/').map(Number);
  const start = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return Date.UTC(y - 1, mo - 1, d) >= start;
}

/** 一個帳戶的代表代號：同帳戶代號裡依序第一個撥現級別（不是累積、轉投入、N 類型），沒有就第一個 */
export function accountRep(catalog: Catalog, code: string): string {
  const codes = accountCodes(catalog, code).sort();
  return codes.find((c) => !/^(累積|轉投入)$|N$/.test(catalog.funds.get(c)?.variant ?? '')) ?? codes[0] ?? code;
}

/**
 * 訂閱人數排行（SPEC §3.11 聚焦清單增補規則 2）：只算單檔訂閱（整個商品訂閱不算），同一人同一帳戶只算一次。
 * 回傳帳戶代表代號與人數，人數多的在前（同數依代號），沒人訂的不列。
 */
export function subscriberRanking(catalog: Catalog, subs: { codes: string[]; series: string[] }[]): { code: string; count: number }[] {
  const count = new Map<string, number>();
  const repOf = new Map<string, string>();
  const rep = (c: string) => repOf.get(c) ?? (repOf.set(c, accountRep(catalog, c)), repOf.get(c)!);
  for (const s of subs) {
    // 只算單檔訂閱：整個商品訂閱會讓商品裡每個帳戶都加一，人數全部並列，代號小的就被排進前幾名（DMA085 事件，2026/12/17）
    const codes = new Set(s.codes);
    const accounts = new Set([...codes].filter((c) => catalog.funds.has(c)).map(rep));
    for (const a of accounts) count.set(a, (count.get(a) ?? 0) + 1);
  }
  return [...count.entries()].map(([code, n]) => ({ code, count: n })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
}

/** 撥回組成表的各月本金比例（最近 12 個月）；月報沒有這張表時回 undefined */
export function capitalRows(r: MonthlyReport): { month: string; principalPct: number }[] | undefined {
  const rows = r.capital ?? r.dists.flatMap((d) => (d.principalPct != null ? [{ month: d.month, principalPct: d.principalPct }] : []));
  return rows.length ? rows.slice(0, 12) : undefined;
}

/** 近 12 個月撥回有動用本金的月數 */
export function capitalDistMonths(r: MonthlyReport): number {
  return (capitalRows(r) ?? []).filter((d) => d.principalPct > 0).length;
}
