import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { highlightLines, highlights } from '../src/core/highlights.js';
import { monthlyFacts } from '../src/core/label.js';
import { capitalDistMonths, capitalRows, classesOutdated, type MonthlyFacts, type StoredMonthly } from '../src/core/monthly.js';
import { parseMonthlyItems } from '../src/scraper/monthly-pdf.js';
import { extractPdfItems } from '../src/scraper/profile-pdf.js';

const parse = async (code: string) =>
  (await parseMonthlyItems(await extractPdfItems(new Uint8Array(readFileSync(new URL(`./fixtures/monthly/${code}-2.pdf`, import.meta.url))))))!;

const facts = (extra: Partial<MonthlyFacts> = {}): MonthlyFacts => ({ reportDate: '2026/11/30', allocation: '股票 94%（北美 54%）、現金 6%', equity: 94, bond: 0, multi: 0, taiwan: 0, capitalMonths: 10, capitalOf: 12, ...extra });
// 趨勢得利 2026/12/24 官網數字
const dma112 = {
  nav: { date: '2026/12/24', nav: 10.75 },
  perf: { asOf: '2026/12/24', withDist: { 三個月: -5.49, 一年: 5.38, 二年: 20.47, 三年: 34.08 }, withoutDist: { 一年: -5.7, 成立以來: 7.5 } },
  distCount: 39,
  currency: '美元',
};

describe('撥回組成表 (principal share per month)', () => {
  // 人工對照 PDF：台新 3/12、0/12、2/3（9 月與 10 月各有兩筆，算一個月），富達 4/12、8/12，安聯 12/12，復華 0/12，貝萊德 10/12、5/12
  it.each([
    ['DMA103', 3, 12],
    ['DMA083', 0, 12],
    ['DMA127', 2, 3],
    ['DMA100', 4, 12],
    ['DMA101', 8, 12],
    ['DMA124', 12, 12],
    ['DMA052', 0, 12],
    ['DMA112', 10, 12],
    ['DMA071', 5, 12],
  ])('%s: %i of %i months', async (code, months, of) => {
    const r = await parse(code);
    expect(capitalRows(r)).toHaveLength(of);
    expect(capitalRows(r)![0].month).toBe('2026/11');
    expect(capitalDistMonths(r)).toBe(months);
    expect(monthlyFacts(r)).toMatchObject({ capitalMonths: months, capitalOf: of });
  });

  it('accumulating classes have no table: unknown, not zero', async () => {
    for (const c of ['DMA084', 'DMA053']) {
      const r = await parse(c);
      expect(capitalRows(r), c).toBeUndefined();
      expect(monthlyFacts(r).capitalMonths, c).toBeUndefined();
    }
  });
});

describe('亮點與留意', () => {
  it('趨勢得利: both highlights, and the matching cautions', () => {
    expect(highlightLines({ ...dma112, facts: facts() })).toEqual({
      allocation: '📊 配置（11/30 月報）：股票 94%（北美 54%）、現金 6%',
      notes: [
        '✅ 亮點：成立以來撥回 39 次，淨值 10.75 仍高於成立時的 10 美元；近一、二、三年含撥回報酬皆為正',
        '⚠️ 留意：近一年不含撥回 -5.70%；近 12 個月有 10 個月撥回含本金',
      ],
    });
  });

  it('a line disappears once its condition no longer holds', () => {
    const at = (nav: number) => highlights({ ...dma112, nav: { date: '2026/12/24', nav }, perf: { ...dma112.perf, withoutDist: { 成立以來: (nav / 10 - 1) * 100 } }, facts: facts() });
    expect(at(10.01).good[0]).toContain('仍高於');
    // 剛好 10 元：既不是高於，也不是低於
    expect(at(10).good.join()).not.toContain('仍高於');
    expect(at(10).care.join()).not.toContain('低於');
    expect(at(9.99).care).toContain('淨值低於成立時的 10 美元');
    const neg = { ...dma112.perf, withDist: { ...dma112.perf.withDist, 一年: -0.98 } };
    expect(highlights({ ...dma112, perf: neg, facts: facts() }).good.join()).not.toContain('皆為正');
  });

  it('says nothing about the starting NAV when it was not 10, or when NAV and performance are from different days', () => {
    expect(highlights({ ...dma112, perf: { ...dma112.perf, withoutDist: { 成立以來: -10 } } }).good.join()).not.toContain('成立時');
    expect(highlights({ ...dma112, perf: { ...dma112.perf, asOf: '2026/12/23' } }).good.join()).not.toContain('成立時');
  });

  it('a class under a year old gets no highlights, only cautions (max 3)', () => {
    const r = highlights({
      nav: { date: '2026/12/24', nav: 7.18 },
      perf: { asOf: '2026/12/24', withDist: { 三個月: -32.01, 成立以來: -25.56 }, withoutDist: { 成立以來: -28.2 } },
      distCount: 4,
      facts: facts({ equity: 87, taiwan: 87, capitalMonths: 2, capitalOf: 3 }),
    });
    expect(r).toEqual({ good: [], care: ['近三月含撥回 -32.01%', '成立未滿一年', '近 3 個月有 2 個月撥回含本金'] });
  });

  it('diversified across three classes, principal in every month', () => {
    const r = highlights({ facts: facts({ equity: 52, bond: 19, multi: 21, capitalMonths: 12 }) });
    expect(r).toEqual({ good: ['股票、債券、多元資產各占一成以上'], care: ['近 12 個月撥回都含本金'] });
  });

  it('no monthly report (not a focus account): no extra lines at all', () => {
    expect(highlightLines(dma112)).toEqual({ notes: [] });
  });
});

it('stored reports without the new figures are read again once', () => {
  const c = { code: 'DMA112', reportDate: '2026/11/30', pdfUrl: '' };
  expect(classesOutdated(undefined)).toBe(false);
  expect(classesOutdated({ classes: [c] } as unknown as StoredMonthly)).toBe(true);
  expect(classesOutdated({ classes: [{ ...c, facts: facts() }] } as unknown as StoredMonthly)).toBe(false);
});
