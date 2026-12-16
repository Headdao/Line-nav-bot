/**
 * 撥回基準日規則與下一次基準日推算（計畫 PR 10、SPEC §3.10）。
 * 規則原文取自投資帳戶介紹 PDF 的「提減（撥回）基準日或頻率」欄位，欄位只寫「有（註 3）」時改從註 3 找「基準日為…」那一句。
 * 下一次基準日不從 PDF 讀，由規則加台灣交易日曆推算：非資產評價日 = 週末與台灣假日，遇到就順延。
 */
import { TW_HOLIDAYS, holidayYears } from './calendar.js';

export type DistRuleKind =
  /** 每月第 N 日（可多個），遇非評價日順延，例如每月 16 日、每月 1 日與 16 日 */
  | { kind: 'daysOfMonthRollForward'; days: number[]; months?: number[] }
  /** 每月第 N 個資產評價日，例如每月第一個資產評價日、每月第 12 個資產評價日 */
  | { kind: 'nthTradingDayOfMonth'; n: number; months?: number[] }
  /** 每月最後一個資產評價日 */
  | { kind: 'lastTradingDayOfMonth'; months?: number[] }
  /** 沒有撥回（累積型） */
  | { kind: 'none' }
  /** 認不出來：只顯示原文，不推算 */
  | { kind: 'unknown' };

const CN = '一二三四五六七八九';
function cnNum(s: string): number {
  if (s === '十') return 10;
  const [a, b] = s.split('十');
  if (b === undefined) return CN.indexOf(a) + 1;
  return (a ? CN.indexOf(a) + 1 : 1) * 10 + (b ? CN.indexOf(b) + 1 : 0);
}

/** 去空白、全形數字轉半形、「第十六」→「第16」 */
export function normRule(text: string): string {
  return text
    .replace(/\s+/g, '')
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/第([一二三四五六七八九十]+)/g, (_, n: string) => `第${cnNum(n)}`);
}

/** 規則原文 → 可計算的規則；認不出來就是 unknown，不猜。 */
export function classifyRule(text: string | undefined): DistRuleKind {
  if (!text) return { kind: 'unknown' };
  const r = normRule(text).replace(/^基準日[為：:]?/, '');
  if (/^無/.test(r)) return { kind: 'none' };
  // 每季：「每季（每年1、4、7及10月）第一個資產評價日」
  let months: number[] | undefined;
  const q = /每(?:季|年)[（(]?每年([\d、,及和與]+)月/.exec(r);
  if (q) months = q[1].split(/[^\d]+/).filter(Boolean).map(Number);
  if (months && (!months.length || months.some((m) => m < 1 || m > 12))) return { kind: 'unknown' };
  const scope = q ? r.slice(q.index + q[0].length).replace(/^[）)]/, '') : r;
  const withMonths = <T extends object>(k: T) => (months ? { ...k, months } : k);
  if (!months && !/^每月/.test(r)) return { kind: 'unknown' };
  if (/最後一個(?:資產)?(?:評價|營業|交易)日/.test(scope)) return withMonths({ kind: 'lastTradingDayOfMonth' as const });
  const nth = /第(\d+)個(?:資產)?(?:評價|營業|交易)日/.exec(scope);
  // 一個月最多約 23 個評價日；「第 0 個」「第 99 個」這種寫錯的永遠算不出日期，當成認不出來
  if (nth) return Number(nth[1]) >= 1 && Number(nth[1]) <= 23 ? withMonths({ kind: 'nthTradingDayOfMonth' as const, n: Number(nth[1]) }) : { kind: 'unknown' };
  const cal = /第(\d+)個日曆日/.exec(scope);
  if (cal) return Number(cal[1]) >= 1 && Number(cal[1]) <= 31 ? withMonths({ kind: 'daysOfMonthRollForward' as const, days: [Number(cal[1])] }) : { kind: 'unknown' };
  // 「每月16日」「每月第16日」「每月1日、16日」「每月第1日與第16日」
  const days = /^(?:每月)?((?:第?\d+日[、與和及,，]?)+)/.exec(scope.replace(/^每月/, ''));
  if (days) {
    const ds = [...days[1].matchAll(/(\d+)日/g)].map((m) => Number(m[1])).filter((d) => d >= 1 && d <= 31);
    if (ds.length) return withMonths({ kind: 'daysOfMonthRollForward' as const, days: [...new Set(ds)].sort((a, b) => a - b) });
  }
  return { kind: 'unknown' };
}

/**
 * 從註的全文找出基準日那一句，例如「基準日為每月 1 日、16 日，如遇非資產評價日時則順延至次一資產評價日」。
 * 括號裡的補充（首次基準日…）和後面的句子不要。
 */
export function ruleSentence(note: string): string | undefined {
  const flat = note.replace(/\n/g, '');
  // 只在句號、分號或「（首次…」截斷；「每季（每年 1、4、7 及 10 月）」這種括號要留著
  const m = /基準日(?:為|：|:)\s*每.*?(?=[。；;]|\s*[（(]\s*首次|$)/.exec(flat);
  return m?.[0].replace(/[，,\s]+$/, '').trim();
}

// ── 日曆 ──

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const weekday = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const isValuationDay = (y: number, m: number, d: number) => {
  const w = weekday(y, m, d);
  return w >= 1 && w <= 5 && !TW_HOLIDAYS.has(iso(y, m, d));
};

/** 從 y/m/d 起（含）往後找第一個評價日，可能跨月 */
function rollForward(y: number, m: number, d: number): [number, number, number] {
  let t = Date.UTC(y, m - 1, d);
  for (let i = 0; i < 40; i++, t += 86_400_000) {
    const dt = new Date(t);
    const [yy, mm, dd] = [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
    if (isValuationDay(yy, mm, dd)) return [yy, mm, dd];
  }
  return [y, m, d];
}

function candidates(rule: DistRuleKind, y: number, m: number): [number, number, number][] {
  if ('months' in rule && rule.months && !rule.months.includes(m)) return [];
  if (rule.kind === 'daysOfMonthRollForward') {
    return rule.days.filter((d) => d <= daysIn(y, m)).map((d) => rollForward(y, m, d));
  }
  const tradingDays: number[] = [];
  for (let d = 1; d <= daysIn(y, m); d++) if (isValuationDay(y, m, d)) tradingDays.push(d);
  if (rule.kind === 'nthTradingDayOfMonth') {
    const d = tradingDays[rule.n - 1];
    return d ? [[y, m, d]] : [];
  }
  if (rule.kind === 'lastTradingDayOfMonth') {
    const d = tradingDays.at(-1);
    return d ? [[y, m, d]] : [];
  }
  return [];
}

export interface NextBaseDate {
  /** YYYY/MM/DD */
  date: string;
  /** 推算時碰到假日表沒有的年份：日期可能不準，要請比爾補假日表 */
  missingHolidayYear?: number;
}

/** 下一次撥回基準日（今天剛好是基準日就是今天）。none／unknown 不推算。today = 'YYYY-MM-DD'（台北日期）。 */
export function nextBaseDate(rule: DistRuleKind | undefined, today: string): NextBaseDate | undefined {
  if (!rule || rule.kind === 'none' || rule.kind === 'unknown') return undefined;
  let [y, m] = today.split('-').map(Number);
  // 從上個月開始算：上個月月底的基準日遇假日可能順延到這個月（例如 12/31 放假順延到 1/3），已過去的日期下面會濾掉
  m--;
  if (m < 1) (m = 12), y--;
  for (let i = 0; i < 16; i++) {
    const hit = candidates(rule, y, m)
      .map(([yy, mm, dd]) => iso(yy, mm, dd))
      .filter((d) => d >= today)
      .sort()[0];
    if (hit) {
      const years = holidayYears();
      const yr = Number(hit.slice(0, 4));
      return { date: hit.replace(/-/g, '/'), ...(years.has(yr) ? {} : { missingHolidayYear: yr }) };
    }
    m++;
    if (m > 12) (m = 1), y++;
  }
  return undefined;
}

/** 對使用者顯示的規則文字：去掉多餘空白（PDF 字距拉開時中間會有空白） */
export function ruleLabel(text: string): string {
  return text.replace(/(?<=[一-鿿（）])\s+(?=[一-鿿（）])/g, '').replace(/\s+/g, ' ').trim();
}
