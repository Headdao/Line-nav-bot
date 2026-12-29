/**
 * 單檔查詢的「配置、亮點、留意」（比爾 2026/12/29，SPEC §3.4.1）：只有聚焦標的有月報，才有這三行。
 *
 * 每一句都綁條件，用當天的淨值與績效現算，條件不成立就不出現；資料缺了也不出現，不猜。
 * 只寫官網和月報查得到的事實，不寫全市場排名，也不寫「領息不傷本」這類說法。
 */
import type { MonthlyFacts } from './monthly.js';
import { minusMonths } from './trend.js';
import type { TrackRecord } from './track.js';

export interface HighlightInput {
  nav?: { date: string; nav: number };
  /** 官網績效（期間 → %） */
  perf?: { asOf?: string; withDist?: Record<string, number>; withoutDist?: Record<string, number> };
  /** 成立以來撥回次數 */
  distCount?: number;
  /** 滾動三年、連續撥回（排程每天算） */
  track?: TrackRecord;
  /** 計價幣別，「美元」時寫 10 美元，其他寫 10 元 */
  currency?: string;
  facts?: MonthlyFacts;
}

const MAX_GOOD = 2;
const MAX_CARE = 3;
/** 連續撥回滿幾個月才寫 */
const MIN_STREAK = 36;

const pct = (n: number) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${Math.abs(n).toFixed(2)}%`;

/** 2022/06/06 → 2022/6 */
const ym = (date: string) => `${date.slice(0, 4)}/${Number(date.slice(5, 7))}`;

/** 成立時的淨值是不是 10：由官網「成立以來」不含撥回報酬反推；績效跟淨值不同天時不判斷 */
function startedAtTen({ nav, perf }: HighlightInput): boolean {
  const since = perf?.withoutDist?.['成立以來'];
  if (!nav || since == null || since <= -100 || perf?.asOf !== nav.date) return false;
  return Math.abs(nav.nav / (1 + since / 100) - 10) < 0.05;
}

export function highlights(input: HighlightInput): { good: string[]; care: string[] } {
  const { nav, perf, distCount, facts } = input;
  const w = perf?.withDist ?? {};
  const o = perf?.withoutDist ?? {};
  const hasPerf = Object.keys(w).length > 0;
  const young = hasPerf && w['一年'] == null;
  const ten = startedAtTen(input);
  const tenText = input.currency === '美元' ? '10 美元' : '10 元';
  const good: string[] = [];
  const care: string[] = [];

  // 撥回：三句意思相近，只取第一個成立的
  const streak = input.track?.streak;
  if (facts?.capitalMonths === 0 && (facts.capitalOf ?? 0) >= 12) good.push(`近 ${facts.capitalOf} 個月撥回都未動用本金`);
  else if (hasPerf && !young && ten && (distCount ?? 0) >= 12 && nav!.nav > 10) good.push(`成立以來撥回 ${distCount} 次，淨值 ${nav!.nav.toFixed(2)} 仍高於成立時的 ${tenText}`);
  else if (streak && streak.months >= MIN_STREAK) good.push(`連續 ${streak.months} 個月撥回，累計每單位 ${streak.total.toFixed(2)} ${input.currency === '美元' ? '美元' : '元'}`);
  // 報酬：同樣只取第一個成立的。滾動三年的進場日要涵蓋滿一年，並寫明期間與最低報酬，看得出是過去的統計
  const roll = input.track?.roll3y;
  if (roll && roll.min > 0 && minusMonths(roll.last, 12) >= roll.first) good.push(`${ym(roll.first)} 至 ${ym(roll.last)} 每個進場日，持有滿三年含撥回皆為正，最低 ${pct(roll.min)}`);
  else if (o['三年'] > 0 && w['三年'] !== o['三年']) good.push(`近三年不含撥回 ${pct(o['三年'])}`);
  else if (['一年', '二年', '三年'].every((k) => w[k] > 0)) good.push('近一、二、三年含撥回報酬皆為正');
  if (facts && facts.equity >= 10 && facts.bond >= 10 && facts.multi >= 10) good.push('股票、債券、多元資產各占一成以上');

  if (w['三個月'] <= -10) care.push(`近三月含撥回 ${pct(w['三個月'])}`);
  if (young) care.push('成立未滿一年');
  // 含與不含相同（累積型）時不必提「不含撥回」；不看撥回次數，撥回頁當天沒抓到也不會寫錯
  if (o['一年'] < 0) care.push(w['一年'] !== o['一年'] ? `近一年不含撥回 ${pct(o['一年'])}` : `近一年 ${pct(o['一年'])}`);
  if (facts?.capitalMonths && facts.capitalOf) {
    const { capitalMonths: n, capitalOf: of } = facts;
    care.push(n === of ? `近 ${of} 個月撥回都含本金` : `近 ${of} 個月有 ${n} 個月撥回含本金`);
  }
  if (facts && facts.taiwan >= 50) care.push(`台股占 ${Math.round(facts.taiwan)}%`);
  if (ten && nav!.nav < 10) care.push(`淨值低於成立時的 ${tenText}`);

  return { good: good.slice(0, MAX_GOOD), care: care.slice(0, MAX_CARE) };
}

/** 接在單檔查詢績效區塊的行：配置，以及亮點／留意 */
export function highlightLines(input: HighlightInput): { allocation?: string; notes: string[] } {
  if (!input.facts) return { notes: [] };
  const { good, care } = highlights(input);
  const [, m, d] = input.facts.reportDate.split('/').map(Number);
  return {
    ...(input.facts.allocation ? { allocation: `📊 配置（${m}/${d} 月報）：${input.facts.allocation}` } : {}),
    notes: [...(good.length ? [`✅ 亮點：${good.join('；')}`] : []), ...(care.length ? [`⚠️ 留意：${care.join('；')}`] : [])],
  };
}
