import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractPdfItems } from '../src/scraper/profile-pdf.js';
import { parseMonthlyItems } from '../src/scraper/monthly-pdf.js';
import { allocationLine } from '../src/core/label.js';

const parse = async (code: string) => parseMonthlyItems(await extractPdfItems(new Uint8Array(readFileSync(new URL(`./fixtures/monthly/${code}-2.pdf`, import.meta.url)))))!;

describe('monthly report layouts added 2026/12/17 (比爾)', () => {
  it('中國信託: date with dashes, size, both performance rows split over two lines, volatility, wrapped holdings', async () => {
    const r = await parse('DMA118');
    expect(r.house).toBe('中國信託');
    expect(r.manager).toBe('中國信託投信');
    expect(r.reportDate).toBe('2026/11/30');
    expect(r.aum).toBe('34,422,742 美元');
    expect(r.currency).toBe('美元');
    expect(r.inception).toBe('2024/03/08');
    expect(r.fundManager).toBe('徐偉傑');
    expect(r.vol1y).toBe(14.06);
    expect(r.perf?.['不含撥回 1年']).toBe('-2.47%');
    expect(r.perf?.['含撥回 成立以來']).toBe('11.53%');
    expect(r.holdings[0]).toEqual({ name: 'Invesco S&P 500 Equal Weight ETF', pct: 23.98 });
    expect(r.holdings).toHaveLength(5);
    // 投組配置是圖片：不算版面改了，標示請看原檔
    expect(r.allocation).toEqual([]);
    expect(r.allocationInImage).toBe(true);
    expect(allocationLine(r)).toBe('月報以圖表呈現，請看月報原檔');

    const w = await parse('DMA060');
    expect(w.holdings.map((h) => h.name)).toContain('iShares 安碩 MSCI 美國優質因數交易所交易基金');
    expect(w.holdings).toHaveLength(5);
    expect(w.vol1y).toBe(16.31);

    // 成立未滿六個月不得揭露績效：沒有績效、沒有一年波動
    const y = await parse('DMA128');
    expect(y.perf).toBeUndefined();
    expect(y.vol1y).toBeUndefined();
    expect(y.holdings[0]).toEqual({ name: 'PIMCO 全球債券基金-機構 H 級類別(累積股份)', pct: 25.02 });
  });

  it('施羅德: title without 運用操作, two performance tables, legend allocation, 美金 → 美元', async () => {
    const r = await parse('DMA098');
    expect(r.house).toBe('施羅德');
    expect(r.manager).toBe('施羅德投信');
    expect(r.reportDate).toBe('2026/11/30');
    expect(r.aum).toBe('110.42 百萬美元');
    expect(r.currency).toBe('美元');
    expect(r.fundManager).toBe('陳雅真');
    expect(r.vol1y).toBe(10.13);
    expect(r.perf?.['含撥回 3年']).toBe('34.76%');
    expect(r.perf?.['不含撥回 成立以來']).toBe('-1.60%');
    // 兩張表都有成立至今時，以「帳戶成立以來」那張（先出現）為準
    expect(r.perf?.['年化波動 成立以來']).toBe('9.31%');
    expect(r.allocation).toEqual([
      { name: '全球型股票基金', pct: 57.01 },
      { name: '新興市場債券基金', pct: 4.6 },
      { name: '新興市場股票基金', pct: 13.18 },
      { name: '現金', pct: 4.53 },
      { name: '歐美債券基金', pct: 10.99 },
      { name: '全球型債券基金', pct: 9.69 },
    ]);
    expect(r.holdings.map((h) => h.pct)).toEqual([10.94, 8.32, 8.26, 6.4, 4.7]);
    expect(allocationLine(r)).toBe('股票 70%（全球 57%）、債券 25%、現金 5%');
  });
});
