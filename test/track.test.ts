import { describe, expect, it } from 'vitest';
import { highlights } from '../src/core/highlights.js';
import { payoutStreak, rolling3y, trackRecord } from '../src/core/track.js';
import type { MonthlyFacts } from '../src/core/monthly.js';

const none = { baseDates: [], amounts: [], navs: [] };

describe('rolling three-year holding', () => {
  it('exits on the next NAV day when the anniversary is a holiday, and leaves out entries not yet three years old', () => {
    const h = { dates: ['2020/01/02', '2020/01/03', '2022/12/30', '2023/01/03', '2023/01/04'], navs: [10, 8, 9, 9, 12] };
    // 01/02 → 01/03 出場 -10%；01/03 → 01/03 出場 +12.5%；2022/12/30 還沒滿三年
    expect(rolling3y(h, none)).toEqual({ entries: 2, first: '2020/01/02', last: '2020/01/03', min: -10 });
    expect(rolling3y({ dates: ['2025/01/02', '2026/01/02'], navs: [10, 11] }, none)).toBeUndefined();
  });

  it('adds payouts after the entry day up to the exit day; one paid on the entry day is not counted', () => {
    const h = { dates: ['2020/01/02', '2021/06/01', '2023/01/02', '2023/01/03'], navs: [10, 10, 9, 9] };
    const d = { baseDates: ['2019/12/31', '2021/05/31', '2022/12/30', '2023/01/02'], payDates: ['2020/01/02', '2021/06/01', '2023/01/02', '2023/01/03'], amounts: [5, 0.5, 0.7, 5], navs: [null, null, null, null] };
    expect(rolling3y(h, d)!.min).toBe(2); // (9 − 10 + 0.5 + 0.7) / 10
  });

  it('a missing payout record is unknown, not zero', () => {
    expect(trackRecord({ dates: ['2020/01/02', '2023/01/03'], navs: [10, 11] }, undefined, '2023/01/03')).toBeUndefined();
  });
});

describe('payout streak', () => {
  const d = (months: string[], amounts = months.map(() => 0.05)) => ({ baseDates: months.map((m) => `${m}/16`), amounts, navs: months.map(() => null) });

  it('counts back to the last gap; a zero payout is a gap; twice a month counts once', () => {
    expect(payoutStreak(d(['2026/08', '2026/10', '2026/11', '2026/11', '2026/12']), '2026/12/24')).toEqual({ months: 3, total: 0.2 });
    expect(payoutStreak(d(['2025/11', '2025/12', '2026/01'], [0.1, 0, 0.1]), '2026/01/20')).toEqual({ months: 1, total: 0.1 });
    expect(payoutStreak(d(['2025/12', '2026/01']), '2026/02/10')!.months).toBe(2);
  });

  it('is over once a month has passed without a payout', () => {
    expect(payoutStreak(d(['2026/09', '2026/10']), '2026/12/24')).toBeUndefined();
    expect(payoutStreak(none, '2026/12/24')).toBeUndefined();
  });
});

describe('highlights from the track record', () => {
  const facts: MonthlyFacts = { reportDate: '2026/11/30', allocation: '', equity: 94, bond: 0, multi: 0, taiwan: 0, capitalMonths: 8, capitalOf: 12 };
  const perf = { asOf: '2026/12/24', withDist: { 一年: 3, 二年: 9, 三年: 24.05 }, withoutDist: { 一年: -4, 三年: 0.61 } };
  const roll3y = { entries: 357, first: '2022/06/27', last: '2023/12/22', min: 18.46 };
  const streak = { months: 52, total: 2.7201 };
  const good = (x: object) => highlights({ perf, currency: '美元', facts, ...x }).good;

  it('states the entry period and the worst result', () => {
    expect(good({ track: { roll3y, streak } })).toEqual(['連續 52 個月撥回，累計每單位 2.72 美元', '2022/6 至 2023/12 每個進場日，持有滿三年含撥回皆為正，最低 +18.46%']);
  });

  it('one losing entry day, or entries spanning less than a year, falls back to the next line', () => {
    expect(good({ track: { roll3y: { ...roll3y, min: -2.27 } } })).toEqual(['近三年不含撥回 +0.61%']);
    expect(good({ track: { roll3y: { ...roll3y, min: 0 } } })).toEqual(['近三年不含撥回 +0.61%']);
    expect(good({ track: { roll3y: { ...roll3y, first: '2023/06/07' } } })).toEqual(['近三年不含撥回 +0.61%']);
    expect(good({ perf: { ...perf, withoutDist: { 三年: -3.07 } } })).toEqual(['近一、二、三年含撥回報酬皆為正']);
  });

  it('payouts without principal need a full 12 months; a streak needs 36', () => {
    expect(good({ facts: { ...facts, capitalMonths: 0 }, track: { streak } })[0]).toBe('近 12 個月撥回都未動用本金');
    expect(good({ facts: { ...facts, capitalMonths: 0, capitalOf: 3 }, track: { streak } })[0]).toContain('連續 52 個月');
    expect(good({ track: { streak: { months: 35, total: 2 } } }).join()).not.toContain('連續');
  });
});
