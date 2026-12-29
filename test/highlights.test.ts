import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { highlightLines, highlights } from '../src/core/highlights.js';
import { PRODUCTS } from '../src/config.js';
import { latestDist } from '../src/core/dist.js';
import { monthlyFacts, risksOf } from '../src/core/label.js';
import { buildCatalog } from '../src/core/report.js';
import { parseProductPage } from '../src/scraper/parse.js';
import { handleText } from '../src/webhook/commands.js';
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

describe('PR 65 review fixes', () => {
  it('counts only payouts that were actually paid', () => {
    const page = { records: [{ baseDate: '2026/12/01', amount: 0.05, nav: 10 }, { baseDate: '2026/11/02', amount: 0 }, { baseDate: '2026/10/01', amount: 0.05 }] };
    expect(latestDist(page)!.count).toBe(2);
  });

  it('says 不含撥回 even when the payout page is missing; an accumulating class does not need it', () => {
    expect(highlights({ ...dma112, distCount: undefined, facts: facts() }).care[0]).toBe('近一年不含撥回 -5.70%');
    expect(highlights({ perf: { withDist: { 一年: -3 }, withoutDist: { 一年: -3 } }, facts: facts({ capitalMonths: undefined }) }).care).toEqual(['近一年 -3.00%']);
  });

  it('label risks use the number of months in the report, not a fixed 12', async () => {
    expect(risksOf(await parse('DMA127'), '')).toContain('近 3 個月有 2 個月撥回含本金');
  });

  it('typing DMA112 gives the whole reply in order; the payout count may come from the sibling class', async () => {
    const pages = PRODUCTS.map(({ code }) => parseProductPage(code, readFileSync(new URL(`./fixtures/${code.toLowerCase()}.html`, import.meta.url), 'utf8')));
    const perf = { asOf: '2026/12/24', withDist: { 一個月: 4.02, 三個月: -5.49, 一年: 5.38, 二年: 20.47, 三年: 34.08, 成立以來: 38.89 }, withoutDist: { 一年: -5.7, 成立以來: 7.5 } };
    const nav = { date: '2026/12/24', nav: '10.75' };
    const entry = { account: 'DMA112', vol1y: 15.7, spice: '中辣', facts: monthlyFacts(await parse('DMA112')) };
    const out = await handleText(
      'DMA112',
      'U1',
      {
        catalog: buildCatalog(PRODUCTS, pages),
        navs: { DMA112: nav, DMA113: nav },
        perf: { DMA112: perf, DMA113: { ...perf, dist: { count: 39, amount: 0.09918, baseDate: '2026/12/01', baseNav: 10.82, rate: 0.9166, navBasis: 'baseDate', currency: '美元' } } },
        focusIndex: { DMA112: entry, DMA113: entry },
        linkBase: 'https://n.example.com',
        footer: '警語',
      },
      { getSubs: async () => ({ codes: [], series: [] }), setSubs: async () => {} },
    );
    expect(out).toHaveLength(1);
    expect(out[0].text.slice(out[0].text.indexOf('📈'))).toBe(
      [
        '📈 貝萊德-趨勢得利 績效（含撥回，2026/12/24）',
        '一個月 +4.02%｜一年 +5.38%｜成立以來 +38.89%',
        '📊 配置（11/30 月報）：股票 94%（北美 54%）、現金 6%',
        '🌶️ 辣度：中辣（一年波動 15.7%）',
        '💰 當次撥回率 0.917%（DMA113，每單位 0.09918 美元 ÷ 基準日淨值 10.82，基準日 2026/12/01）',
        '✅ 亮點：成立以來撥回 39 次，淨值 10.75 仍高於成立時的 10 美元；近一、二、三年含撥回報酬皆為正',
        '⚠️ 留意：近一年不含撥回 -5.70%；近 12 個月有 10 個月撥回含本金',
        '',
        '🔗 官網淨值',
        'DMA112：https://n.example.com/DMA112',
        '',
        '警語',
      ].join('\n'),
    );
  });
});
