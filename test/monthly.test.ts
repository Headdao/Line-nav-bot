import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../src/config.js';
import { buildCatalog, siblings } from '../src/core/report.js';
import { parseProductPage } from '../src/scraper/parse.js';
import { capitalDistMonths, diffMonthly, monthlyDue, previousMonth, type MonthlyReport, type StoredMonthly } from '../src/core/monthly.js';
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
