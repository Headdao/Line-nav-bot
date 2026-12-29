/**
 * 類全委標示（計畫 PR 12、SPEC §3.11）：只做聚焦清單的帳戶。
 *
 * 能照抄的照抄（月報：規模、配置、波動、撥回含本金月數；投資帳戶介紹：撥回年率、加碼機制、投資策略），
 * 需要判斷的（特色徽章、料理方式、保存方式、過敏原）用這裡的規則表產生，比爾可以用 labelOverrides/{帳戶} 覆寫。
 * 標示在讀取時才組（API），所以覆寫或規則改了不必重跑排程。
 */
import { capitalDistMonths, capitalRows, spiceOf, type MonthlyFacts, type MonthlyReport, type Spice, type StoredMonthly } from './monthly.js';
export { SPICE_LEVELS, spiceOf, type Spice } from './monthly.js';
import type { FundProfile } from './profile.js';
import type { Catalog } from './report.js';

export type ControlKind = '恆溫' | '溫控' | '常溫';

/** 特色徽章，依示意稿的順序 */
export const BADGES = ['台股', '全球股票', '股債平衡', 'ETF 組合', '基金組合', '風控機制', '加碼撥回', '美元計價'] as const;
export type Badge = (typeof BADGES)[number];

/** 比爾的覆寫（labelOverrides/{帳戶}）：有寫的欄位取代規則產生的值，月報更新不會蓋掉 */
export interface LabelOverride {
  name?: string;
  allocation?: string;
  method?: string;
  control?: { kind: ControlKind; note: string };
  distribution?: string[];
  risks?: string;
  badgesAdd?: Badge[];
  badgesRemove?: Badge[];
}

export interface FundLabel {
  account: string;
  codes: string[];
  name: string;
  manager?: string;
  currency?: string;
  rr?: string;
  /** 淨重：規模（原幣別，億／萬） */
  aum?: string;
  /** 同帳戶有兩個以上代號時，各代號的規模（規模相同的代號併成一列；比爾 2026/12/17） */
  aumByCode?: { codes: string[]; aum: string }[];
  reportDate: string;
  vol1y?: number;
  spice?: Spice;
  /** 成份表一行 */
  allocation: string;
  /** 配置由圓餅圖推得 */
  allocationEstimated: boolean;
  method: string;
  control: { kind: ControlKind; note: string };
  distribution: string[];
  risks: string;
  badges: Badge[];
  capitalDistMonths?: number;
  pdfUrl: string;
  /** 哪些欄位用了比爾的覆寫 */
  overridden: string[];
}

// ── 資產分類 ──

type AssetClass = 'equity' | 'bond' | 'multi' | 'cash' | 'other';

export function assetClass(name: string): AssetClass {
  if (/現金|約當現金|貨幣/.test(name)) return 'cash';
  if (/多元|多重|平衡/.test(name)) return 'multi';
  if (/債/.test(name)) return 'bond';
  if (/股/.test(name)) return 'equity';
  return 'other';
}

const isTaiwan = (name: string) => /台灣|臺灣|台股/.test(name);
const isHighYield = (name: string) => /非投資等級|非投等|高收益/.test(name);
const isEmBond = (name: string) => /新興市場債/.test(name);

const r0 = (n: number) => `${Math.round(n)}%`;

function sums(r: MonthlyReport) {
  const s = { equity: 0, bond: 0, multi: 0, cash: 0, other: 0, taiwan: 0, highYield: 0, emBond: 0 };
  for (const a of r.allocation) {
    s[assetClass(a.name)] += a.pct;
    if (assetClass(a.name) === 'equity' && isTaiwan(a.name)) s.taiwan += a.pct;
    if (isHighYield(a.name)) s.highYield += a.pct;
    if (isEmBond(a.name)) s.emBond += a.pct;
  }
  return s;
}

/** 成份表：大類加總，由大到小，不到 1% 的不列；股票最大的區域放括號 */
export function allocationLine(r: MonthlyReport): string {
  if (!r.allocation.length) return r.allocationInImage ? '月報以圖表呈現，請看月報原檔' : '—';
  const s = sums(r);
  const eq = r.allocation.filter((a) => assetClass(a.name) === 'equity').sort((a, b) => b.pct - a.pct);
  const top = eq[0];
  // 括號裡放最大的股票區域；分類名只有「股票」（沒有區域）時不放，避免「股票 50（股票 50）」
  const region = top?.name.replace(/型?股票(基金)?$/, '').trim();
  const parts: [string, number][] = [
    [`股票 ${r0(s.equity)}${region && s.equity >= 20 ? `（${region} ${r0(top.pct)}）` : ''}`, s.equity],
    [`債券 ${r0(s.bond)}`, s.bond],
    [`${r.allocation.some((a) => /平衡/.test(a.name)) && !r.allocation.some((a) => /多元/.test(a.name)) ? '平衡型' : '多元資產'} ${r0(s.multi)}`, s.multi],
    [`現金 ${r0(s.cash)}`, s.cash],
    [`其他 ${r0(s.other)}`, s.other],
  ];
  return parts
    .filter(([, v]) => v >= 1)
    .sort((a, b) => b[1] - a[1])
    .map(([t]) => t)
    .join('、');
}

/** 單檔查詢用的重點數字（core/highlights.ts），每個代號讀自己的月報 */
export function monthlyFacts(r: MonthlyReport): MonthlyFacts {
  const s = sums(r);
  const cap = capitalRows(r);
  return {
    reportDate: r.reportDate,
    ...(r.allocation.length ? { allocation: allocationLine(r) } : {}),
    equity: s.equity,
    bond: s.bond,
    multi: s.multi,
    taiwan: s.taiwan,
    ...(cap ? { capitalMonths: capitalDistMonths(r), capitalOf: cap.length } : {}),
  };
}

/** 各代號規模，兩個以上代號才列；同規模的代號併成一列 */
export function aumRows(classes: StoredMonthly['classes']): { codes: string[]; aum: string }[] | undefined {
  const rows: { codes: string[]; aum: string }[] = [];
  for (const c of classes ?? []) {
    const aum = aumLabel(c.aum);
    if (!aum) continue;
    const same = rows.find((r) => r.aum === aum);
    if (same) same.codes.push(c.code);
    else rows.push({ codes: [c.code], aum });
  }
  return rows.reduce((n, r) => n + r.codes.length, 0) >= 2 ? rows : undefined;
}

/** 規模換成億／萬（原幣別），讀不懂就照原文 */
export function aumLabel(aum: string | undefined): string | undefined {
  if (!aum) return undefined;
  const cur = /(美元|美金|台幣|新台幣|新臺幣|澳幣|人民幣)/.exec(aum)?.[1]?.replace(/^新(台|臺)幣$/, '台幣').replace(/^美金$/, '美元');
  const m = /([\d,.]+)\s*(億|百萬|萬|千)?/.exec(aum);
  if (!m || !cur) return aum;
  const n = Number(m[1].replace(/,/g, '')) * (m[2] === '億' ? 1e8 : m[2] === '百萬' ? 1e6 : m[2] === '萬' ? 1e4 : m[2] === '千' ? 1e3 : 1);
  // 讀不懂的單位會變成很小的數字，照原文，不印「0 萬」
  if (!Number.isFinite(n) || n < 1e4) return aum;
  if (n >= 1e8) return `${(n / 1e8).toFixed(n >= 1e10 ? 0 : n >= 1e9 ? 1 : 2).replace(/\.0+$/, '')} 億${cur}`;
  return `${Math.round(n / 1e4).toLocaleString('en-US')} 萬${cur}`;
}

const ETF_RE = /ETF|指數股票型/i;

/** 料理方式：看前五大是 ETF 還是基金 */
function methodOf(r: MonthlyReport, scope: string | undefined): { method: string; etf: boolean; funds: boolean } {
  const etf = r.holdings.filter((h) => ETF_RE.test(h.name)).length;
  const fund = r.holdings.length - etf;
  if (!r.holdings.length) return { method: scope ? `投資範圍：${scope}` : '—', etf: false, funds: false };
  if (etf >= 3) return { method: `ETF 組合：前五大有 ${etf} 檔 ETF`, etf: true, funds: false };
  if (fund >= 3) return { method: `基金組合：前五大有 ${fund} 檔基金${etf ? `、${etf} 檔 ETF` : ''}`, etf: false, funds: true };
  return { method: `基金與 ETF：前五大 ${fund} 檔基金、${etf} 檔 ETF`, etf: false, funds: false };
}

/** 保存方式：投資策略寫明波動目標＝恆溫；依指標調整＝溫控；其他＝常溫 */
export function controlOf(strategy: string | undefined): { kind: ControlKind; note: string } {
  const s = (strategy ?? '').replace(/\s+/g, '');
  const sentences = s.split(/[。；;]|（\d）|\(\d\)/).filter(Boolean);
  const pick = (re: RegExp) => sentences.find((x) => re.test(x));
  const target = /年化波動[率度]?\d+(?:\.\d+)?%|目標波動|波動[率度]?(控管|管理|控制)|波動度控管/;
  const indicator = /壓力指數|隱含波動|風控指標|指標|訊號|模型/;
  const short = (x: string) => (x.length > 40 ? `${x.slice(0, 39)}…` : x);
  const t = pick(target);
  if (t) return { kind: '恆溫', note: short(/年化波動[率度]?\d+(?:\.\d+)?%/.exec(t) ? `目標${/年化波動[率度]?\d+(?:\.\d+)?%/.exec(t)![0]}` : t) };
  const i = pick(indicator);
  if (i) return { kind: '溫控', note: short(i) };
  return { kind: '常溫', note: '由經理人依市場判斷調整' };
}

/** 品名：去掉「法國巴黎人壽」「新臺幣／外幣」「投資帳戶」 */
export const shortAccount = (s: string) =>
  s.replace(/^法國巴黎人壽/, '').replace(/^(新臺幣|新台幣|外幣|美元)/, '').replace(/投資帳戶$/, '').trim();

/** 年率欄位的一段一段：表頭那種沒有數字的段（「淨值區間 每單位資產提減(撥回)年率」）不要 */
const rateText = (v: string) =>
  v
    .split(/\s*(?:\n|\/)\s*/)
    .map((x) => x.trim())
    .filter((x) => /\d/.test(x))
    .join('；');

const DIST_KEY = /撥回.*(年率|金額)|提減.*(年率|金額)/;
const BONUS_KEY = /加碼/;

/** 撥回方式：每個撥回方式一行，內容相同的代號併在一起；累積、轉投入直接註明 */
export function distributionLines(catalog: Catalog, codes: string[], profiles: Record<string, FundProfile | undefined>): string[] {
  const lines: { codes: string[]; text: string }[] = [];
  const notes: string[] = [];
  for (const c of codes) {
    const f = catalog.funds.get(c);
    if (!f) continue;
    if (f.variant.startsWith('累積') || f.variant.startsWith('轉投入')) {
      notes.push(`${c} 為${f.variant}型`);
      continue;
    }
    const p = profiles[c];
    const fields = p?.fields ?? {};
    const rate = Object.entries(fields).find(([k]) => DIST_KEY.test(k))?.[1];
    const bonus = Object.entries(fields).find(([k]) => BONUS_KEY.test(k))?.[1];
    const parts = [
      p?.distRule ? `${p.distRule}撥回` : '',
      rate ? rateText(rate) : '',
      bonus && !/^無$/.test(bonus.trim()) ? `加碼：${bonus.replace(/\s*\n\s*/g, '').replace(/\s*\/\s*/g, '')}` : bonus ? '無加碼' : '',
    ].filter(Boolean);
    if (!parts.length) continue;
    const text = parts.join('；');
    const same = lines.find((l) => l.text === text);
    if (same) same.codes.push(c);
    else lines.push({ codes: [c], text });
  }
  const many = lines.length > 1;
  return [...lines.map((l) => (many ? `${l.codes.join('／')}（${catalog.funds.get(l.codes[0])?.variant ?? ''}）：${l.text}` : l.text)), ...notes];
}

const NEGATION = /不得|不投資|不可|不會|不從事|不使用|不以|禁止|除外|排除/;

/** 投資策略、範圍或註裡有提到槓桿／反向，且那一句不是「不得投資…」這種否定句 */
export function allowsLeverage(text: string): boolean {
  return text
    .split(/[。；;\n]/)
    .some((x) => /槓桿|反向/.test(x) && !NEGATION.test(x));
}

/** 過敏原：規則產生的主要風險 */
export function risksOf(r: MonthlyReport, strategyText: string, distributes = r.dists.length > 0): string {
  const s = sums(r);
  const out: string[] = [];
  if (s.taiwan >= 50) out.push(`台股集中（${r0(s.taiwan)}）${r.vol1y != null && r.vol1y >= 18 ? `、高波動（一年 ${r.vol1y.toFixed(1)}%）` : ''}`);
  else if (s.equity >= 90) out.push(`高股票比重（${r0(s.equity)}）`);
  if (s.highYield >= 3) out.push(`非投等債 ${r0(s.highYield)}`);
  if (s.emBond >= 3) out.push(`新興市場債 ${r0(s.emBond)}`);
  if (allowsLeverage(strategyText)) out.push('可用槓桿／反向 ETF');
  const cap = capitalRows(r);
  if (cap) {
    const n = capitalDistMonths(r);
    if (n) out.push(`近 ${cap.length} 個月有 ${n} 個月撥回含本金`);
  }
  const ex1y = r.perf?.['不含撥回 1年'];
  if (ex1y && Number.parseFloat(ex1y) < 0 && distributes) out.push(`撥回高於報酬，近一年淨值 ${ex1y}`);
  return out.length ? out.join('；') : '—';
}

export interface LabelInput {
  catalog: Catalog;
  monthly: StoredMonthly;
  profiles: Record<string, FundProfile | undefined>;
  override?: LabelOverride;
}

export function buildLabel({ catalog, monthly, profiles, override }: LabelInput): FundLabel {
  const r = monthly.report;
  const head = monthly.account;
  const f = catalog.funds.get(head);
  const headProfile = profiles[head] ?? monthly.codes.map((c) => profiles[c]).find(Boolean);
  const strategy = headProfile?.fields['投資策略'];
  const scope = headProfile?.fields['投資範圍'] ?? r.fields?.['投資標的'];
  const strategyText = [strategy, scope, ...Object.values(headProfile?.notes ?? {}).map((n) => n.text)].filter(Boolean).join(' ');
  const s = sums(r);
  const m = methodOf(r, scope);
  const auto = {
    name: shortAccount(f ? f.account + f.suffix : r.title ?? head),
    allocation: allocationLine(r),
    method: m.method,
    control: controlOf(strategy),
    distribution: distributionLines(catalog, monthly.codes, profiles),
    // 帳戶裡有撥現的級別（不是只有累積、轉投入）才談「撥回高於報酬」
    risks: risksOf(r, strategyText, monthly.codes.some((c) => !/^(累積|轉投入)/.test(catalog.funds.get(c)?.variant ?? '累積'))),
  };
  const currency = r.currency ?? headProfile?.fields['計價幣別']?.replace(/^新(台|臺)幣$/, '台幣');
  const bonus = monthly.codes.some((c) => {
    const b = Object.entries(profiles[c]?.fields ?? {}).find(([k]) => BONUS_KEY.test(k))?.[1];
    return !!b && !/^無$/.test(b.trim());
  });
  const badgeOn: Record<Badge, boolean> = {
    台股: s.taiwan >= 50,
    全球股票: s.equity - s.taiwan >= 30,
    股債平衡: s.equity >= 30 && s.equity <= 70 && s.bond + s.multi >= 20,
    'ETF 組合': m.etf,
    基金組合: m.funds,
    風控機制: (override?.control ?? auto.control).kind !== '常溫',
    加碼撥回: bonus,
    美元計價: currency === '美元',
  };
  const overridden: string[] = [];
  const pickO = <K extends keyof typeof auto>(k: K): (typeof auto)[K] => {
    const v = override?.[k as keyof LabelOverride];
    if (v != null && !(Array.isArray(v) && !v.length)) {
      overridden.push(k);
      return v as (typeof auto)[K];
    }
    return auto[k];
  };
  const name = pickO('name');
  const allocation = pickO('allocation');
  const method = pickO('method');
  const control = pickO('control');
  const distribution = pickO('distribution');
  const risks = pickO('risks');
  for (const b of override?.badgesAdd ?? []) badgeOn[b] = true;
  for (const b of override?.badgesRemove ?? []) badgeOn[b] = false;
  if (override?.badgesAdd?.length || override?.badgesRemove?.length) overridden.push('badges');
  const rr = headProfile?.rr ?? r.fields?.['風險報酬等級'];
  const aumByCode = aumRows(monthly.classes);
  const cap = capitalRows(r) ? capitalDistMonths(r) : undefined;
  return {
    account: head,
    codes: monthly.codes,
    name,
    ...(r.manager ? { manager: r.manager } : {}),
    ...(currency ? { currency } : {}),
    ...(rr ? { rr } : {}),
    ...(aumLabel(r.aum) ? { aum: aumLabel(r.aum) } : {}),
    ...(aumByCode ? { aumByCode } : {}),
    reportDate: r.reportDate,
    ...(r.vol1y != null ? { vol1y: r.vol1y, spice: spiceOf(r.vol1y) } : {}),
    allocation,
    allocationEstimated: !overridden.includes('allocation') && !!r.allocationFromChart,
    method,
    control,
    distribution,
    risks,
    badges: BADGES.filter((b) => badgeOn[b]),
    ...(cap != null ? { capitalDistMonths: cap } : {}),
    pdfUrl: monthly.pdfUrl,
    overridden,
  };
}

/** 從 Firestore 讀到的覆寫：格式不對的欄位丟掉 */
export function parseOverride(raw: unknown): LabelOverride | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const badges = (v: unknown) => (Array.isArray(v) ? (v.filter((b) => (BADGES as readonly string[]).includes(b)) as Badge[]) : undefined);
  const out: LabelOverride = {};
  for (const k of ['name', 'allocation', 'method', 'risks'] as const) if (str(o[k])) out[k] = str(o[k]);
  const c = o.control as Record<string, unknown> | undefined;
  if (c && ['恆溫', '溫控', '常溫'].includes(c.kind as string) && str(c.note)) out.control = { kind: c.kind as ControlKind, note: str(c.note)! };
  if (Array.isArray(o.distribution)) {
    const d = o.distribution.map(str).filter((x): x is string => !!x);
    if (d.length) out.distribution = d;
  }
  if (badges(o.badgesAdd)?.length) out.badgesAdd = badges(o.badgesAdd);
  if (badges(o.badgesRemove)?.length) out.badgesRemove = badges(o.badgesRemove);
  return Object.keys(out).length ? out : undefined;
}
