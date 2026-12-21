import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import iconv from 'iconv-lite';
import { fetchPerfDist } from '../src/scraper/fetch.js';
import { distRate, latestDist } from '../src/core/dist.js';
import { normDate, parseDistPage } from '../src/scraper/dist.js';
import { parsePerfPage, periodName } from '../src/scraper/perf.js';

// PR 1 實測存下的官網頁面（比爾 2026/12/16 在 Mac 上抓，已轉成 UTF-8）
const page = (code: string, kind: 'mcp03' | 'mcp04') => {
  const dir = new URL(`./fixtures/probe/${code}/`, import.meta.url);
  const f = readdirSync(dir).find((n) => n.startsWith(`${kind}__`))!;
  return readFileSync(new URL(f, dir), 'utf8');
};

describe('performance page (mcp03)', () => {
  it('maps 資產撥回前 to 含撥回 and 資產撥回後 to 不含撥回, all periods', () => {
    const p = parsePerfPage(page('DMA112', 'mcp03'))!;
    expect(p.withDist).toEqual({ 今年以來: 1.18, 一個月: -6.62, 三個月: -9.65, 六個月: -8.35, 一年: 2.17, 二年: 13.32, 三年: 29.14, 成立以來: 33.3 });
    expect(p.withoutDist.一年).toBe(-8.21);
    expect(p.withoutDist.成立以來).toBe(2.9);
    // 「－」不存成 0
    expect('五年' in p.withDist).toBe(false);
  });

  it('含撥回 is never below 不含撥回 on the sample accounts (guards against swapping the rows)', () => {
    for (const code of ['DMA003', 'DMA004', 'DMA083', 'DMA112', 'DMA127']) {
      const p = parsePerfPage(page(code, 'mcp03'))!;
      for (const [k, v] of Object.entries(p.withDist)) if (k in p.withoutDist) expect(v).toBeGreaterThanOrEqual(p.withoutDist[k]);
    }
  });

  it('accumulation class has identical rows; a young account has only some periods', () => {
    const acc = parsePerfPage(page('DMA084', 'mcp03'))!;
    expect(acc.withDist).toEqual(acc.withoutDist);
    expect(acc.withDist.五年).toBe(115.44);
    const young = parsePerfPage(page('DMA127', 'mcp03'))!;
    expect(Object.keys(young.withDist)).toEqual(['一個月', '三個月', '成立以來']);
  });

  it('normalizes period headers and rejects pages without the table', () => {
    expect(periodName('近一年(%)')).toBe('一年');
    expect(periodName('今年以來(%)')).toBe('今年以來');
    expect(periodName('成立以來(%)')).toBe('成立以來');
    expect(parsePerfPage('<html><table><tr><td>x</td></tr></table></html>')).toBeUndefined();
    const t = parsePerfPage('<table><tr><th>帳戶績效</th><th>近一年(%)</th><th></th></tr><tr><td>資產撥回前</td><td>+4.61%</td><td>1</td></tr><tr><td>資產撥回後</td><td>-1.35</td><td>2</td></tr></table>')!;
    expect(t).toEqual({ withDist: { 一年: 4.61 }, withoutDist: { 一年: -1.35 } });
  });
});

describe('distribution page (mcp04)', () => {
  it('reads the latest record with base-date NAV and currency', () => {
    const d = parseDistPage(page('DMA112', 'mcp04'))!;
    expect(d).toMatchObject({ frequency: '月', currency: '美元', navBasis: 'baseDate' });
    expect(d.method).toContain('現金收益');
    expect(d.records[0]).toEqual({ baseDate: '2026/11/02', payDate: '2026/11/03', amount: 0.1024, nav: 11.17, annualRate: 11 });
    expect(d.records.length).toBeGreaterThan(30);
  });

  it('older accounts give 撥回日淨值; 轉投入 has extra columns', () => {
    const d3 = parseDistPage(page('DMA003', 'mcp04'))!;
    expect(d3).toMatchObject({ frequency: '雙週', navBasis: 'payDate' });
    expect(d3.records[0]).toEqual({ baseDate: '2026/11/16', payDate: '2026/11/17', amount: 0.025, nav: 6.75, annualRate: 8.89 });
    const d4 = parseDistPage(page('DMA004', 'mcp04'))!;
    expect(d4.method).toContain('再投入');
    expect(d4.records[0]).toMatchObject({ baseDate: '2026/12/01', amount: 0.025, nav: 6.77 });
  });

  it('TWD account and accumulation class with no records', () => {
    expect(parseDistPage(page('DMA083', 'mcp04'))).toMatchObject({ currency: '新台幣', navBasis: 'baseDate' });
    const acc = parseDistPage(page('DMA084', 'mcp04'))!;
    expect(acc).toMatchObject({ method: '無', frequency: '無', records: [] });
    expect(latestDist(acc)).toBeUndefined();
  });
});

describe('distribution page: robustness', () => {
  it('returns undefined for a maintenance or broken page, so callers keep the old value', () => {
    expect(parseDistPage('<html><body>系統維護中</body></html>')).toBeUndefined();
    expect(parseDistPage('<html><table><tr><td>x</td><td>y</td></tr></table></html>')).toBeUndefined();
  });

  it('pads unpadded dates, keeps zero amounts and drops negative ones', () => {
    expect(normDate('2026/6/9')).toBe('2026/06/09');
    expect(normDate('2026/12/09')).toBe('2026/12/09');
    expect(normDate('x')).toBeUndefined();
    const html = `<table><tr><td>資產撥回頻率</td><td>月</td></tr></table>
      <table><tr><th>資產撥回基準日</th><th>資產撥回基準日淨值</th><th>每單位資產撥回金額(美元)</th></tr>
      <tr><td>2026/12/1</td><td>10.00</td><td>0</td></tr>
      <tr><td>2026/11/2</td><td>10.00</td><td>-0.05</td></tr>
      <tr><td>2026/10/1</td><td>10.00</td><td>0.05</td></tr></table>`;
    expect(parseDistPage(html)!.records.map((r) => [r.baseDate, r.amount])).toEqual([
      ['2026/12/01', 0],
      ['2026/10/01', 0.05],
    ]);
  });
});

describe('distribution rate', () => {
  it('= amount ÷ base-date NAV, in percent, and matches the site annual rate', () => {
    const d = latestDist(parseDistPage(page('DMA112', 'mcp04'))!)!;
    expect(d).toMatchObject({ amount: 0.1024, baseDate: '2026/11/02', baseNav: 11.17, navBasis: 'baseDate', currency: '美元', frequency: '月' });
    expect(d.rate).toBe(0.9167);
    // 官網年化 = 當次 × 12
    expect(Math.round(d.rate! * 12 * 100) / 100).toBe(11);
    expect(distRate(0.042, 10.12)).toBe(0.415);
  });

  it('falls back to our NAV history, then leaves the rate empty instead of guessing', () => {
    const page = { records: [{ baseDate: '2026/11/16', amount: 0.05 }] };
    expect(latestDist(page, { dates: ['2026/11/16'], navs: [10] })).toMatchObject({ baseNav: 10, navBasis: 'history', rate: 0.5 });
    expect(latestDist(page, { dates: ['2026/11/16'], navs: [0] })!.rate).toBeUndefined();
    const none = latestDist(page, { dates: ['2026/11/17'], navs: [10] })!;
    expect(none.baseNav).toBeUndefined();
    expect(none.rate).toBeUndefined();
  });
});

describe('fetchPerfDist', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps the performance when the distribution page cannot be fetched', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    vi.stubGlobal('fetch', async (url: string) =>
      url.includes('mcp03') ? new Response(new Uint8Array(iconv.encode(page('DMA112', 'mcp03'), 'big5'))) : new Response('', { status: 503 }),
    );
    const pending = fetchPerfDist('DMA112');
    await vi.runAllTimersAsync();
    const r = await pending;
    expect(r.perf?.withDist.一年).toBe(2.17);
    expect(r.dist).toBeUndefined();
  });
});
