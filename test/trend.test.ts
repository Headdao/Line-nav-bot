import { readFileSync } from 'node:fs';
import iconv from 'iconv-lite';
import { describe, expect, it, vi } from 'vitest';
import { distHistoryFromPage, sameDistHistory } from '../src/core/dists.js';
import { mergeHistoryAll, type NavHistory } from '../src/core/history.js';
import { checkTrend, formatTrendMismatches, pickDists } from '../src/core/trend-check.js';
import { distEffectiveDates, minusMonths, periodReturn, rangeStart, trendSeries, type TrendRange } from '../src/core/trend.js';
import { backfillCodes, pendingBackfill, type BackfillDeps } from '../src/job/backfill.js';
import { parseDistPage } from '../src/scraper/dist.js';
import { navRangeUrl } from '../src/scraper/fetch.js';
import { parseNavPage } from '../src/scraper/parse.js';
import { parsePerfPage } from '../src/scraper/perf.js';

const big5 = (f: string) => iconv.decode(readFileSync(new URL(`./fixtures/trend/${f}`, import.meta.url)), 'big5');

// DMA112 實際資料（2026/12/17 抓）：自訂區間成立以來淨值、撥回公告、官網績效頁
const navs = parseNavPage(big5('mcp02-range-DMA112.html'));
const hist: NavHistory = {
  dates: navs.map((p) => p.date).reverse(),
  navs: navs.map((p) => Number(p.nav)).reverse(),
};
const dist = distHistoryFromPage(parseDistPage(big5('mcp04-DMA112.html'))!);
const official = parsePerfPage(big5('mcp03-DMA112.html'))!;

describe('moneydj custom-range NAV page', () => {
  it('reads both half tables: every day since inception, newest first', () => {
    expect(navs).toHaveLength(809);
    expect(navs[0]).toEqual({ date: '2026/12/16', nav: '10.17' });
    expect(navs.at(-1)).toEqual({ date: '2023/06/26', nav: '10.00' });
  });

  it('builds the range url', () => {
    expect(navRangeUrl('DMA112', '2026/12/17')).toBe('https://cardif.moneydj.com/w/mcp/mcp02_DMA112_0_2000-1-1_2026-12-17.djhtm');
    expect(navRangeUrl('DMA112', '2027-01-05')).toBe('https://cardif.moneydj.com/w/mcp/mcp02_DMA112_0_2000-1-1_2027-1-5.djhtm');
  });
});

describe('distribution history', () => {
  it('stores the full list oldest first, null for a missing NAV', () => {
    expect(dist.baseDates).toHaveLength(39);
    expect(dist.baseDates[0] < dist.baseDates[38]).toBe(true);
    expect(dist.baseDates.at(-1)).toBe('2026/12/01');
    expect(dist.amounts.at(-1)).toBe(0.09918);
    expect(distHistoryFromPage({ records: [{ baseDate: '2026/01/02', amount: 0.1 }] }).navs).toEqual([null]);
  });

  it('accumulation accounts have none; 轉投入 has its own table', () => {
    expect(distHistoryFromPage(parseDistPage(big5('mcp04-DMA084.html'))!)).toEqual({ baseDates: [], payDates: [], amounts: [], navs: [] });
    expect(distHistoryFromPage(parseDistPage(big5('mcp04-DMA113.html'))!).baseDates).toHaveLength(39);
  });

  it('compares lists', () => {
    expect(sameDistHistory(undefined, dist)).toBe(false);
    expect(sameDistHistory(structuredClone(dist), dist)).toBe(true);
    expect(sameDistHistory({ ...dist, amounts: [...dist.amounts.slice(0, -1), 0.1] }, dist)).toBe(false);
    // 舊資料沒有 payDates → 重寫一次補上；只有撥回日不同也要重寫
    const { payDates: _p, ...noPay } = dist;
    expect(sameDistHistory(noPay, dist)).toBe(false);
    expect(sameDistHistory({ ...dist, payDates: dist.payDates!.map(() => null) }, dist)).toBe(false);
    // 累積型兩邊都是空的：不寫
    expect(sameDistHistory({ baseDates: [], amounts: [], navs: [] }, { baseDates: [], payDates: [], amounts: [], navs: [] })).toBe(true);
  });
});

describe('trend returns match the official performance page (DMA112)', () => {
  const pairs: [TrendRange, string][] = [
    ['ytd', '今年以來'],
    ['3m', '三個月'],
    ['6m', '六個月'],
    ['1y', '一年'],
    ['2y', '二年'],
    ['all', '成立以來'],
  ];
  it.each(pairs)('%s = 官網「%s」', (range, key) => {
    const p = periodReturn(hist, dist, range)!;
    expect(p.date).toBe('2026/12/16');
    expect(Number(p.withDist.toFixed(2))).toBe(official.withDist[key]);
    expect(Number(p.withoutDist.toFixed(2))).toBe(official.withoutDist[key]);
  });

  it('series starts at 0 and accumulates distributions after the start date only', () => {
    const i = rangeStart(hist, '1y')!;
    expect(hist.dates[i]).toBe('2025/12/16');
    const s = trendSeries(hist, dist, i);
    expect(s[0]).toMatchObject({ withDist: 0, withoutDist: 0, cumDist: 0 });
    expect(s.at(-1)!.cumDist).toBeCloseTo(1.2628, 4);
  });
});

describe('period start', () => {
  it('clamps to the month end instead of overflowing', () => {
    expect(minusMonths('2026/08/31', 6)).toBe('2026/02/28');
    expect(minusMonths('2028/08/31', 6)).toBe('2028/02/29');
    expect(minusMonths('2026/03/31', 1)).toBe('2026/02/28');
    expect(minusMonths('2026/12/16', 12)).toBe('2025/12/16');
    expect(minusMonths('2026/01/15', 24)).toBe('2024/01/15');
  });

  it('counts distributions by 撥回日: base date the day before the start still counts (官網 DMA058 一年)', () => {
    const h: NavHistory = { dates: ['2025/12/16', '2025/12/17', '2025/12/18', '2026/12/17'], navs: [8.23, 8.17, 8.18, 7.68] };
    const d = { baseDates: ['2025/12/16', '2026/06/16'], payDates: ['2025/12/17', '2026/06/17'], amounts: [0.04286, 0.03841], navs: [null, null] };
    const s = trendSeries(h, d, 1);
    expect(s[0]).toMatchObject({ date: '2025/12/17', withDist: 0, cumDist: 0 });
    expect(s[1].cumDist).toBeCloseTo(0.04286, 6);
    expect(s.at(-1)!.cumDist).toBeCloseTo(0.08127, 6);
    // 沒有撥回日（舊資料）：用基準日之後的下一個淨值日，結果一樣
    const old = { baseDates: d.baseDates, amounts: d.amounts, navs: d.navs };
    expect(distEffectiveDates(h, old)).toEqual(['2025/12/17', '2026/12/17']);
    expect(trendSeries(h, old, 1).at(-1)!.cumDist).toBeCloseTo(0.08127, 6);
    // 基準日就是最後一天、沒有撥回日：撥回日還沒到，不計入（不能退回基準日）
    const last = { baseDates: ['2025/12/16', '2026/12/17'], amounts: [0.04286, 0.036], navs: [null, null] };
    expect(distEffectiveDates(h, last)).toEqual(['2025/12/17', null]);
    expect(trendSeries(h, last, 1).at(-1)!.cumDist).toBeCloseTo(0.04286, 6);
  });

  it('counts a distribution based on the start date itself, from the next point on (官網 DMA114 今年以來)', () => {
    const h: NavHistory = { dates: ['2025/12/30', '2025/12/31', '2026/01/02', '2026/12/16'], navs: [10.2, 10.1, 10, 9.5] };
    const d = { baseDates: ['2025/12/31', '2026/06/30'], amounts: [0.08, 0.08], navs: [null, null] };
    const s = trendSeries(h, d, rangeStart(h, 'ytd')!);
    expect(s[0]).toMatchObject({ date: '2025/12/31', withDist: 0, cumDist: 0 });
    expect(s[1].cumDist).toBeCloseTo(0.08, 6);
    expect(s.at(-1)!.cumDist).toBeCloseTo(0.16, 6);
  });

  it('hides ranges the history does not reach', () => {
    const young: NavHistory = { dates: ['2026/03/02', '2026/06/12', '2026/06/20', '2026/12/16'], navs: [10, 10.2, 10.5, 11] };
    expect(rangeStart(young, 'ytd')).toBeUndefined();
    expect(rangeStart(young, '1y')).toBeUndefined();
    // 2026/06/16 沒有淨值：往前找 06/12（官網口徑），不是往後找 06/20
    expect(rangeStart(young, '6m')).toBe(1);
    expect(rangeStart(young, 'all')).toBe(0);
    expect(periodReturn(young, undefined, 'all')).toMatchObject({ withDist: 10, withoutDist: 10 });
    expect(rangeStart({ dates: [], navs: [] }, 'all')).toBeUndefined();
  });
});

describe('backfill', () => {
  const deps = (over: Partial<BackfillDeps> = {}): BackfillDeps & { saved: Record<string, unknown> } => {
    const saved: Record<string, unknown> = {};
    return {
      fetchNavRange: async () => [
        { date: '2026/12/16', nav: '10.17' },
        { date: '2026/12/15', nav: '10.15' },
      ],
      fetchDistPage: async () => ({ records: [{ baseDate: '2026/12/01', amount: 0.1, nav: 10.8 }] }),
      getHistories: async () => ({ DMA112: { dates: ['2026/12/15', '2026/12/16'], navs: [10.15, 10.2] } }),
      getDists: async () => ({}),
      saveHistoryDocs: async (d) => void Object.assign(saved, { history: d }),
      saveDists: async (d) => void Object.assign(saved, { dists: d }),
      sleep: async () => {},
      log: () => {},
      saved,
      ...over,
    };
  };

  it('merges by date, the newly read value wins, and only writes with write: true', async () => {
    const d = deps();
    const dry = await backfillCodes(d, ['DMA112'], { to: '2026/12/17' });
    expect(dry.done[0]).toMatchObject({ code: 'DMA112', count: 2, first: '2026/12/15', last: '2026/12/16', added: 0, dists: 1 });
    expect(d.saved).toEqual({});
    await backfillCodes(d, ['DMA112'], { to: '2026/12/17', write: true });
    expect(d.saved.history).toEqual({ DMA112: { dates: ['2026/12/15', '2026/12/16'], navs: [10.15, 10.17] } });
    expect(d.saved.dists).toEqual({ DMA112: { baseDates: ['2026/12/01'], payDates: [null], amounts: [0.1], navs: [10.8] } });
  });

  it('waits between requests and retries a 404 or an empty table', async () => {
    const sleep = vi.fn(async () => {});
    let n = 0;
    const fetchNavRange = vi.fn(async () => {
      if (++n === 1) throw new Error('HTTP 404');
      if (n === 2) return [];
      return [{ date: '2026/12/16', nav: '10.17' }];
    });
    const r = await backfillCodes(deps({ sleep, fetchNavRange }), ['DMA112'], { to: '2026/12/17' });
    expect(r.done).toHaveLength(1);
    expect(fetchNavRange).toHaveBeenCalledTimes(3);
    // 第一個請求不等；重試兩次各等 10 秒；撥回頁等 3 秒
    expect(sleep.mock.calls.map((c) => (c as unknown as number[])[0])).toEqual([10_000, 10_000, 3000]);
  });

  it('gives up after the retries and lists the code as failed', async () => {
    const r = await backfillCodes(deps({ fetchNavRange: async () => [] }), ['DMA112', 'DMA113'], { to: '2026/12/17', write: true });
    expect(r.done).toEqual([]);
    expect(r.failed.map((f) => f.code)).toEqual(['DMA112', 'DMA113']);
    expect(r.failed[0].reason).toMatch(/淨值表是空的/);
  });

  it('still writes the NAVs when only the distribution page is broken (DMA097 returns HTTP 500)', async () => {
    const onDone = vi.fn(async (_c: string) => {});
    const fetchDistPage = async () => Promise.reject(new Error('HTTP 500'));
    const d = deps({ fetchDistPage, onDone });
    const r = await backfillCodes(d, ['DMA097'], { to: '2026/12/17', write: true });
    expect(r.failed).toEqual([]);
    expect(r.done[0]).toMatchObject({ code: 'DMA097', dists: null, distError: '撥回公告：HTTP 500' });
    expect(Object.keys(d.saved.history as object)).toEqual(['DMA097']);
    expect(d.saved.dists).toBeUndefined();
    expect(onDone).toHaveBeenCalledWith('DMA097');
  });

  it('records each code as soon as it is written, so an interrupted run can resume', async () => {
    const onDone = vi.fn(async (_c: string) => {});
    let n = 0;
    const fetchNavRange = async () => {
      if (++n === 2) throw new Error('HTTP 404');
      return [{ date: '2026/12/16', nav: '10.17' }];
    };
    await backfillCodes(deps({ onDone }), ['DMA112'], { to: '2026/12/17' });
    expect(onDone).not.toHaveBeenCalled();
    await backfillCodes(deps({ onDone, fetchNavRange }), ['DMA112', 'DMA113', 'DMA114'], { to: '2026/12/17', write: true, retries: 0 });
    expect(onDone.mock.calls.map((c) => c[0])).toEqual(['DMA112', 'DMA114']);
  });

  it('merges thousands of points in one pass', () => {
    const many = navs.map((p) => p).reverse();
    const merged = mergeHistoryAll({ dates: ['2026/12/16'], navs: [9] }, many)!;
    expect(merged.dates).toEqual(hist.dates);
    expect(merged.navs.at(-1)).toBe(10.17);
    expect(mergeHistoryAll(merged, many)).toBeUndefined();
    expect(mergeHistoryAll(undefined, [{ date: '2026/1/2', nav: '1' }, { date: '2026/01/02', nav: '0' }])).toBeUndefined();
  });

  it('picks codes not yet backfilled, at most 10 a day', () => {
    const codes = Array.from({ length: 15 }, (_, i) => `DMA${String(i + 1).padStart(3, '0')}`);
    expect(pendingBackfill(codes, ['DMA001', 'DMA003'])).toEqual(codes.filter((c) => c !== 'DMA001' && c !== 'DMA003').slice(0, 10));
    expect(pendingBackfill(codes, codes)).toEqual([]);
  });
});

describe('daily check against the official performance page', () => {
  it('DMA112 matches on the NAV date the page was fetched', () => {
    expect(checkTrend('DMA112', hist, dist, official.withDist, '2026/12/16')).toEqual([]);
  });

  it('a page one NAV date behind still matches (checks the previous NAV date too)', () => {
    const extra: NavHistory = { dates: [...hist.dates, '2026/12/17'], navs: [...hist.navs, 10.5] };
    expect(checkTrend('DMA112', extra, dist, official.withDist, '2026/12/17')).toEqual([]);
  });

  it('reports a distribution missing from the middle of the list, rounded, on the asOf date', () => {
    const drop = <T>(a: T[]) => a.filter((_, i) => i !== a.length - 3);
    const missing = { baseDates: drop(dist.baseDates), amounts: drop(dist.amounts), navs: drop(dist.navs) };
    const r = checkTrend('DMA112', hist, missing, official.withDist, '2026/12/16');
    expect(r.map((m) => m.period)).toEqual(['一年', '今年以來']);
    expect(r[0]).toMatchObject({ code: 'DMA112', official: official.withDist['一年'], asOf: '2026/12/16' });
    expect(formatTrendMismatches(r)).toContain('DMA112 一年：自算');
  });

  it('uses 不含撥回 to find which day the official page is for, and skips when it is ahead of our NAVs', () => {
    // 官網績效頁已經是 12/16，我們的淨值只到 12/15（2026/12/22 DMA052 等）：不含撥回兩天都對不上 → 今天不核對
    const behind: NavHistory = { dates: hist.dates.slice(0, -1), navs: hist.navs.slice(0, -1) };
    expect(checkTrend('DMA112', behind, dist, official.withDist, '2026/12/15', official.withoutDist)).toEqual([]);
    // 沒給不含撥回時照舊會誤報
    expect(checkTrend('DMA112', behind, dist, official.withDist, '2026/12/15').length).toBeGreaterThan(0);
    // 日期對得上、撥回真的缺一筆：照常通知
    const drop = <T>(a: T[]) => a.filter((_, i) => i !== a.length - 3);
    const missing = { baseDates: drop(dist.baseDates), payDates: drop(dist.payDates!), amounts: drop(dist.amounts), navs: drop(dist.navs) };
    expect(checkTrend('DMA112', hist, missing, official.withDist, '2026/12/16', official.withoutDist).map((m) => m.period)).toEqual(['一年', '今年以來']);
    expect(checkTrend('DMA112', hist, dist, official.withDist, '2026/12/16', official.withoutDist)).toEqual([]);
  });

  it('lists at most 20 mismatches so the notice stays within one LINE message', () => {
    const many = Array.from({ length: 258 }, (_, i) => ({ code: `DMA${String(Math.floor(i / 2) + 1).padStart(3, '0')}`, period: i % 2 ? '今年以來' : '一年', ours: -12.34, official: 12.34, asOf: '2026/12/16' }));
    const text = formatTrendMismatches(many);
    expect(text.split('\n')).toHaveLength(22);
    expect(text).toContain('…等共 258 筆（129 檔）');
    expect(text.length).toBeLessThan(5000);
  });

  it('skips periods the page or the history lacks', () => {
    expect(checkTrend('DMA112', hist, dist, {}, '2026/12/16')).toEqual([]);
    expect(checkTrend('DMA112', undefined, dist, official.withDist, '2026/12/16')).toEqual([]);
    const young: NavHistory = { dates: ['2026/10/01', '2026/12/16'], navs: [10, 11] };
    expect(checkTrend('X', young, undefined, { 一年: 99 }, '2026/12/16')).toEqual([]);
  });

  it('borrows a same-NAV sibling\'s distributions when its own list is empty', () => {
    const navs = { A: { date: '2026/12/16', nav: '10.17' }, B: { date: '2026/12/16', nav: '10.17' }, C: { date: '2026/12/16', nav: '12.00' } };
    const empty = { baseDates: [], amounts: [], navs: [] };
    expect(pickDists('B', ['A', 'B', 'C'], navs, { A: dist, B: empty })).toBe(dist);
    expect(pickDists('C', ['A', 'B', 'C'], navs, { A: dist, C: empty })).toBe(empty);
    expect(pickDists('A', ['A', 'B'], navs, { A: dist, B: empty })).toBe(dist);
  });
});
