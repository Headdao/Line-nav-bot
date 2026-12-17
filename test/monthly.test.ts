import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../src/config.js';
import { buildCatalog, siblings } from '../src/core/report.js';
import { parseProductPage } from '../src/scraper/parse.js';
import { accountCodes, capitalDistMonths, diffMonthly, monthlyDue, previousMonth, volExpected, type MonthlyReport, type StoredMonthly } from '../src/core/monthly.js';
import { updateMonthly, type MonthlyDeps } from '../src/job/monthly.js';

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const catalog = buildCatalog(PRODUCTS, ['UA0054', 'UA0093', 'UA0078', 'UA0053', 'UA0081', 'UA0080', 'UA0072'].map((c) => parseProductPage(c, fx(`${c.toLowerCase()}.html`))));

const report = (reportDate: string, extra: Partial<MonthlyReport> = {}): MonthlyReport => ({
  reportDate,
  aum: '97,293,750.83 USD',
  vol1y: 11.5,
  allocation: [
    { name: '北美股票', pct: 53.59 },
    { name: '現金', pct: 5.63 },
  ],
  holdings: [],
  dists: [
    { month: '2026/11', amount: '0.10240', profitPct: 0, principalPct: 100 },
    { month: '2026/10', amount: '0.10660', profitPct: 40, principalPct: 60 },
    { month: '2026/09', amount: '0.10808', profitPct: 100, principalPct: 0 },
  ],
  ...extra,
});

describe('monthly report rules', () => {
  it('is due from the 15th until last month’s report is in', () => {
    expect(previousMonth('2027-01-20')).toBe('2026/12');
    expect(monthlyDue(undefined, '2026-12-14')).toBe(false);
    expect(monthlyDue(undefined, '2026-12-15')).toBe(true);
    const have = { report: report('2026/11/30') } as StoredMonthly;
    expect(monthlyDue(have, '2026-12-20')).toBe(false);
    expect(monthlyDue(have, '2027-01-15')).toBe(true);
    expect(monthlyDue(have, '2027-01-10')).toBe(false);
  });

  it('lists meaningful changes for 比爾', () => {
    expect(capitalDistMonths(report('2026/11/30'))).toBe(2);
    const next = report('2026/12/31', {
      aum: '99,000,000.00 USD',
      vol1y: 12.1,
      allocation: [
        { name: '北美股票', pct: 47.0 },
        { name: '債券', pct: 10 },
      ],
      dists: [{ month: '2026/12', amount: '0.1', profitPct: 100, principalPct: 0 }],
    });
    const n = diffMonthly('趨勢得利', report('2026/11/30'), next)!;
    expect(n).toContain('📊 趨勢得利 月報（2026/12）');
    expect(n).toContain('規模 97,293,750.83 USD → 99,000,000.00 USD');
    expect(n).toContain('一年波動 11.5% → 12.1%');
    expect(n).toContain('北美股票 53.6% → 47.0%');
    expect(n).toContain('新增配置 債券 10.0%');
    expect(n).toContain('配置 現金（原 5.6%）不見了');
    expect(n).toContain('近 12 個月撥回含本金 2 → 0 個月');
    expect(diffMonthly('趨勢得利', report('2026/11/30'), report('2026/12/31'))).toMatch(/沒有明顯變化/);
    expect(diffMonthly('趨勢得利', undefined, report('2026/11/30'))).toBe('📊 趨勢得利 月報（2026/11）已讀入。');
  });
});

describe('monthly report review fixes (PR 31)', () => {
  it('groups every payout class of an account (incl. 累積 and N), with the focus code first', () => {
    expect(accountCodes(catalog, 'DMA083')).toEqual(['DMA083', 'DMA084', 'DMA127']);
    expect(accountCodes(catalog, 'DMA127')).toEqual(['DMA127', 'DMA083', 'DMA084']);
    expect(accountCodes(catalog, 'DMA124')).toEqual(['DMA124', 'DMA125']);
    expect(accountCodes(catalog, 'DMA999')).toEqual([]);
  });

  it('a young account (under a year) is not expected to have one-year volatility', () => {
    expect(volExpected(report('2026/11/30', { inception: '2026/8/24' }))).toBe(false);
    expect(volExpected(report('2026/11/30', { inception: '2025/11/30' }))).toBe(true);
    expect(volExpected(report('2026/11/30'))).toBe(true);
  });

  it('does not report a volatility change that rounds to the same figure', () => {
    const n = diffMonthly('X', report('2026/11/30', { vol1y: 15.71 }), report('2026/12/31', { vol1y: 15.74 }))!;
    expect(n).not.toContain('一年波動');
  });
});

describe('monthly report job', () => {
  function deps(opts: { focus?: string[]; missing?: string[] } = {}) {
    const store: Record<string, StoredMonthly> = {};
    let date = '2026/11/30';
    const d = {
      store,
      setReportDate: (r: string) => void (date = r),
      fetchPdf: vi.fn(async (url: string) => {
        if (opts.missing?.some((c) => url.includes(c))) throw new Error('HTTP 404');
        return new TextEncoder().encode(`%PDF-${url}-${date}`);
      }),
      parsePdf: vi.fn(async () => report(date)),
      getFocus: async () => opts.focus ?? ['DMA112', 'DMA113', 'DMA118', 'DMA999'],
      getMonthly: async (a: string[]) => Object.fromEntries(a.filter((x) => store[x]).map((x) => [x, store[x]])),
      saveMonthly: async (items: Record<string, StoredMonthly>) => void Object.assign(store, items),
    } satisfies MonthlyDeps & Record<string, unknown>;
    return d;
  }

  it('reads each focus account once (by its head code), then waits for next month', async () => {
    const d = deps();
    const r = await updateMonthly(d, catalog, '2026-12-15', { log: () => {} });
    const head112 = siblings(catalog, 'DMA112')[0];
    expect(r.updated.sort()).toEqual([siblings(catalog, 'DMA118')[0], head112].sort());
    expect(d.store[head112].codes).toEqual(siblings(catalog, 'DMA112'));
    expect(d.store[head112].pdfUrl).toBe(`https://cardif.moneydj.com/SaveFile/McpDoc/${head112}-2.pdf`);
    expect(r.notices.some((n) => n.includes('月報（2026/11）已讀入'))).toBe(true);

    d.fetchPdf.mockClear();
    await updateMonthly(d, catalog, '2026-12-16', { log: () => {} });
    expect(d.fetchPdf).not.toHaveBeenCalled();
  });

  it('keeps trying daily while the site still has the old file, and notifies only at month end', async () => {
    const d = deps();
    await updateMonthly(d, catalog, '2026-12-15', { log: () => {} });
    // 1 月 15 日：官網還是 11 月的檔
    d.parsePdf.mockClear();
    let r = await updateMonthly(d, catalog, '2027-01-15', { log: () => {} });
    expect(d.parsePdf).not.toHaveBeenCalled(); // 雜湊沒變就不解析
    expect(r.updated).toEqual([]);
    expect(r.notices).toEqual([]);
    // 1 月 16 日：換成 12 月的
    d.setReportDate('2026/12/31');
    r = await updateMonthly(d, catalog, '2027-01-16', { log: () => {} });
    expect(r.updated.length).toBe(2);
    expect(r.notices.every((n) => n.includes('月報（2026/12）'))).toBe(true);
  });

  it('falls back to another code of the same account, and reports failures at month end', async () => {
    const head = siblings(catalog, 'DMA112')[0];
    const other = siblings(catalog, 'DMA112')[1];
    const d = deps({ focus: ['DMA112'], missing: [head] });
    const r = await updateMonthly(d, catalog, '2026-12-15', { log: () => {} });
    expect(d.store[head].pdfUrl).toContain(`${other}-2.pdf`);
    expect(r.failed).toEqual([]);

    const none = deps({ focus: ['DMA112'], missing: siblings(catalog, 'DMA112') });
    expect((await updateMonthly(none, catalog, '2026-12-15', { log: () => {} })).notices).toEqual([]);
    const end = await updateMonthly(none, catalog, '2026-12-28', { log: () => {} });
    expect(end.failed).toEqual([head]);
    expect(end.notices.at(-1)).toMatch(/月報這個月還沒讀到/);
  });
});

describe('monthly report PDF parser (2026/11 fixtures, 5 layouts)', () => {
  const parsed: Record<string, Promise<import('../src/scraper/monthly-pdf.js').ParsedMonthly | undefined>> = {};
  const get = (code: string) =>
    (parsed[code] ??= (async () => {
      const { extractPdfItems } = await import('../src/scraper/profile-pdf.js');
      const { parseMonthlyItems } = await import('../src/scraper/monthly-pdf.js');
      return parseMonthlyItems(await extractPdfItems(new Uint8Array(readFileSync(new URL(`./fixtures/monthly/${code}-2.pdf`, import.meta.url)))));
    })());

  it('貝萊德 (趨勢得利): basics, perf table on split rows, pie allocation, distribution table', async () => {
    const r = (await get('DMA112'))!;
    expect(r).toMatchObject({
      reportDate: '2026/11/30',
      house: '貝萊德',
      title: '法國巴黎人壽趨勢得利投資帳戶',
      manager: '貝萊德投信',
      fundManager: '巫文慈',
      custodian: '華南銀行',
      inception: '2023/6/26',
      currency: '美元',
      nav: '10.70',
      aum: '97,293,750.83 美元',
      vol1y: 15.7,
      allocationFromChart: true,
    });
    expect(r.perf).toMatchObject({ '含撥回 1年': '5.6%', '不含撥回 1年': '-5.6%', '含撥回 成立以來': '37.4%', '年化波動 3個月': '19.6%' });
    expect(r.allocation[0]).toEqual({ name: '北美股票', pct: 53.59 });
    expect(r.allocation.reduce((a, b) => a + b.pct, 0)).toBeCloseTo(100, 0);
    expect(r.holdings).toHaveLength(5);
    expect(r.holdings[4]).toEqual({ name: 'iShares Core MSCI EMU UCITS ETF', pct: 7.5 });
    expect(r.dists).toHaveLength(12);
    expect(r.dists[0]).toEqual({ month: '2026/11', amount: '0.10240', profitPct: 0, principalPct: 100 });
    expect(capitalDistMonths(r)).toBe(10);
  });

  it('台新 (台灣金贊): vol from 年化標準差(1年), allocation values on the next line, 投資標的 written around the label', async () => {
    const r = (await get('DMA083'))!;
    expect(r).toMatchObject({ house: '台新', manager: '台新投信', aum: '47,842萬台幣', nav: '19.0800', vol1y: 39.23, inception: '2021/4/9', currency: '台幣' });
    expect(r.fields?.['投資標的']).toBe('ETF、台股基金、貨幣基金、債券基金');
    expect(r.perf).toMatchObject({ '不含撥回 1年': '38.56%', '含撥回 1年': '46.02%' });
    expect(r.allocation.find((a) => a.name === '台灣股票')?.pct).toBe(87.28);
    expect(r.holdings).toHaveLength(5);
    const fr = (await get('DMA103'))!;
    expect(fr.allocation.find((a) => a.name === '非投資等級債券')?.pct).toBe(5.89);
    expect(fr.allocation.find((a) => a.name === '新興市場債券')?.pct).toBe(6.54);
    // 新帳戶：一年波動寫 0.00% 當成沒有
    expect((await get('DMA127'))!.vol1y).toBeUndefined();
  });

  it('復華 (台灣新益): perf table, 累積型「帳戶績效」counts as both', async () => {
    const r = (await get('DMA052'))!;
    expect(r).toMatchObject({ house: '復華', fundManager: '陳泳如', aum: '82.38 億台幣', nav: '18.14', vol1y: 29.93 });
    expect(r.perf).toMatchObject({ '含撥回 成立以來': '160.03%', '不含撥回 成立以來': '81.40%', '年化波動 5年': '18.27%' });
    expect(r.allocation.map((a) => a.name)).toEqual(['台灣股票', '平衡型', '投資等級債券及複合債券', '非投資等級債券', '現金']);
    expect(r.holdings[0]).toEqual({ name: '復華 5 至 10 年期投資等級債券指數基金 - 新臺幣', pct: 9.11 });
    const acc = (await get('DMA053'))!;
    expect(acc.perf?.['含撥回 1年']).toBe('30.70%');
    expect(acc.perf?.['不含撥回 1年']).toBe('30.70%');
  });

  it('安聯 (好勢承雙): header split over three lines, current-month allocation column without subtotals, last distribution', async () => {
    const r = (await get('DMA124'))!;
    expect(r).toMatchObject({ house: '安聯', fundManager: '鄭宇廷', aum: '10,726 百萬台幣', inception: '2025/10/16', vol1y: 15.92 });
    expect(r.perf).toMatchObject({ '含撥回 今年以來': '9.85%', '含撥回 成立以來': '14.72%', '不含撥回 成立以來': '3.00%' });
    expect(r.allocation).toHaveLength(12);
    expect(r.allocation[0]).toEqual({ name: '台灣股票', pct: 24.08 });
    expect(r.allocation.some((a) => /合計|總計/.test(a.name))).toBe(false);
    expect(r.dists).toEqual([{ month: '2026/11', amount: '0.044375' }]);
  });

  it('富達 (前瞻趨勢、趨勢創新): leaf allocation rows, wrapped holding names, horizontal distribution record', async () => {
    const r = (await get('DMA101'))!;
    expect(r).toMatchObject({ house: '富達', aum: '12.19 百萬美元', nav: '9.95', vol1y: 11.8 });
    expect(r.fields).toMatchObject({ 風險報酬等級: 'RR3', 撥回頻率: '每月一次' });
    expect(r.allocation.map((a) => a.name)).toEqual(['全球投資等級債券', '美國股票', '全球股票', '亞太股票', '歐洲股票', '新興市場股票', '現金及約當現金']);
    expect(r.holdings[1]).toEqual({ name: '富達基金－歐元債券基金(A 股累計美元避險)', pct: 13.77 });
    expect(r.dists[0]).toEqual({ month: '2026/11', amount: '0.05991' });
    expect(r.perf).toMatchObject({ '不含撥回 3個月': '-7.10%', '含撥回 3年': '24.58%' });
    const biweekly = (await get('DMA100'))!;
    expect(biweekly.dists.slice(0, 2)).toEqual([
      { month: '2026/11', date: '2026/11/16', amount: '0.02079' },
      { month: '2026/11', date: '2026/11/02', amount: '0.02119' },
    ]);
  });

  it('every focus head parses with the numbers the labels need', async () => {
    for (const c of ['DMA083', 'DMA052', 'DMA124', 'DMA112', 'DMA100', 'DMA101', 'DMA071', 'DMA103']) {
      const r = (await get(c))!;
      expect(r.reportDate, c).toBe('2026/11/30');
      expect(r.aum, c).toBeTruthy();
      expect(r.vol1y, c).toBeGreaterThan(0);
      expect(r.allocation.length, c).toBeGreaterThan(3);
      expect(r.holdings.length, c).toBe(5);
    }
  });
});

describe('monthly report job: month end and labels', () => {
  function deps(reportDate: string, extra: Partial<MonthlyReport> = {}) {
    const store: Record<string, StoredMonthly> = {};
    return {
      store,
      fetchPdf: vi.fn(async (url: string) => new TextEncoder().encode(`%PDF-${url}`)),
      parsePdf: vi.fn(async () => report(reportDate, extra)),
      getFocus: async () => ['DMA083', 'DMA084', 'DMA112'],
      getMonthly: async (a: string[]) => Object.fromEntries(a.filter((x) => store[x]).map((x) => [x, store[x]])),
      saveMonthly: async (items: Record<string, StoredMonthly>) => void Object.assign(store, items),
    } satisfies MonthlyDeps & Record<string, unknown>;
  }

  it('stores the whole account under the focus code, and skips a second code of the same account', async () => {
    const d = deps('2026/11/30');
    const r = await updateMonthly(d, catalog, '2026-12-15', { log: () => {} });
    expect(r.updated).toEqual(['DMA083', 'DMA112']);
    expect(d.store.DMA083.codes).toEqual(['DMA083', 'DMA084', 'DMA127']);
    expect(d.store.DMA083.pdfUrl).toContain('DMA083-2.pdf');
  });

  it('at month end, warns about accounts whose site file is still the old month', async () => {
    const d = deps('2026/11/30');
    await updateMonthly(d, catalog, '2026-12-15', { log: () => {} });
    // 1 月：官網一直放著 11 月那份（雜湊沒變）
    expect((await updateMonthly(d, catalog, '2027-01-20', { log: () => {} })).notices).toEqual([]);
    const end = await updateMonthly(d, catalog, '2027-01-28', { log: () => {} });
    expect(end.failed).toEqual([]);
    expect(end.notices.at(-1)).toMatch(/還沒讀到 2026\/12 的：.*DMA083|還沒讀到 2026\/12 的/);
  });

  it('does not call a young account\'s missing one-year volatility a layout change', async () => {
    const young = deps('2026/11/30', { vol1y: undefined, inception: '2026/8/24' });
    expect((await updateMonthly(young, catalog, '2026-12-15', { log: () => {} })).notices.some((n) => n.includes('讀不到'))).toBe(false);
    const broken = deps('2026/11/30', { vol1y: undefined, inception: '2020/1/1' });
    expect((await updateMonthly(broken, catalog, '2026-12-15', { log: () => {} })).notices.some((n) => n.includes('讀不到：一年波動'))).toBe(true);
  });
});
