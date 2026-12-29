import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../src/config.js';
import { isTradingDay, taipeiNow } from '../src/core/calendar.js';
import { buildCatalog, catalogToJSON } from '../src/core/report.js';
import { mergeHistory, type NavHistory } from '../src/core/history.js';
import { DEFAULT_APP_CONFIG } from '../src/core/app-config.js';
import type { NavPoint } from '../src/core/types.js';
import { errorText, runScrapeJob, staleLine, type RunState, type SnapshotMeta, type Store } from '../src/job/scrape-job.js';
import type { LineClient } from '../src/line/client.js';
import type { FundPerf, PerfDistPages } from '../src/core/perf.js';
import { pageExcerpt, parseProductPage } from '../src/scraper/parse.js';
import { seriesNameFromTitle } from '../src/core/naming.js';
import type { DistHistory } from '../src/core/dists.js';

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const fetchProduct = async (c: string) => parseProductPage(c, fx(`${c.toLowerCase()}.html`));

function memoryStore(initial: Record<string, NavPoint> = {}) {
  let snapshot = { ...initial };
  let meta: SnapshotMeta = {};
  const runs: Record<string, RunState | undefined> = {};
  const history: Record<string, NavHistory> = {};
  let perf: Record<string, FundPerf> = {};
  const dists: Record<string, DistHistory> = {};
  const store: Store = {
    getDists: async (codes) => Object.fromEntries(codes.filter((c) => dists[c]).map((c) => [c, dists[c]])),
    saveDists: vi.fn(async (d: Record<string, DistHistory>) => void Object.assign(dists, d)),
    saveHistoryDocs: async (d) => void Object.assign(history, d),
    markBackfilled: async (codes) => void (meta = { ...meta, backfilled: [...new Set([...(meta.backfilled ?? []), ...codes])] }),
    markTrendAlerted: async (codes, month) =>
      void (meta = { ...meta, trendAlerted: { ...meta.trendAlerted, ...Object.fromEntries(codes.map((c) => [c, month])) } }),
    getPerf: async () => JSON.parse(JSON.stringify(perf)),
    savePerf: async (p) => void (perf = JSON.parse(JSON.stringify(p))),
    getHistories: async (codes) => Object.fromEntries(codes.filter((c) => history[c]).map((c) => [c, history[c]])),
    getSnapshot: async () => ({ ...snapshot }),
    getMeta: async () => JSON.parse(JSON.stringify(meta)),
    saveSnapshot: async (f, m) => {
      snapshot = { ...f };
      // 跟 Firestore 的 mergeFields 一樣：只覆寫有給的欄位，trendAlerted、backfilled 等其他欄位保留
      meta = { ...meta, ...JSON.parse(JSON.stringify(m)) };
    },
    addNotices: async (n) => void (meta = { ...meta, pendingNotices: [...(meta.pendingNotices ?? []), ...n] }),
    archive: async () => {},
    saveHistory: async (points) => {
      let n = 0;
      for (const [c, p] of Object.entries(points)) {
        const next = mergeHistory(history[c], p);
        if (next) (history[c] = next), n++;
      }
      return n;
    },
    lockRun: async (date, now) => {
      const cur = runs[date];
      if (cur && (cur.status === 'done' || cur.status === 'failed')) return null;
      if (cur?.status === 'running' && now - cur.lockedAt < 600_000) return null;
      return (runs[date] = cur ? { ...cur, status: 'running', lockedAt: now } : { attempts: 0, pushed: false, status: 'running', lockedAt: now });
    },
    saveRun: async (d, s) => void (runs[d] = { ...s }),
    markCrashNotified: async (d) => {
      if (runs[d]?.crashNotified) return false;
      runs[d] = { attempts: 0, pushed: false, status: 'running', lockedAt: 0, ...runs[d], crashNotified: true };
      return true;
    },
    getUserSubs: async () => undefined,
    evaluateAlerts: vi.fn(async (_navs: Record<string, NavPoint>) => 0),
    getAppConfig: async () => DEFAULT_APP_CONFIG,
  };
  return { store, runs, history, dists, perf: () => perf, snap: () => snapshot, meta: () => meta, setMeta: (m: SnapshotMeta) => void (meta = m) };
}

function fakeLine(used = 0) {
  const push = vi.fn(async (_to: string, _texts: string[]) => {});
  const line: LineClient = { push, reply: vi.fn(), quotaConsumption: async () => used, quota: async () => 200 };
  return { line, push };
}

// 2026/12/14（一）台北時間
const at = (hhmm: string) => new Date(`2026-12-14T${hhmm}:00+08:00`);
const allCodes = async () => {
  const pages = await Promise.all(PRODUCTS.map((p) => fetchProduct(p.code)));
  return [...new Set(pages.flatMap((p) => p.funds.map((f) => f.code)))];
};
const navsFor = (codes: string[], date: string) => ({
  navs: Object.fromEntries(codes.map((c) => [c, { date, nav: '9.99' }])),
  failed: [] as string[],
});

describe('calendar', () => {
  it('knows weekends and holidays in Taipei time', () => {
    expect(taipeiNow(new Date('2026-12-14T04:15:00Z'))).toMatchObject({ date: '2026-12-14', minutes: 735, weekday: 1 });
    expect(isTradingDay('2026-12-25', 5)).toBe(false);
    expect(isTradingDay('2026-12-19', 6)).toBe(false);
    expect(isTradingDay('2026-12-14', 1)).toBe(true);
  });
});

describe('scrape job', () => {
  it('skips outside the window and on holidays', async () => {
    const { store } = memoryStore();
    const deps = { store, fetchProduct, fetchNavs: vi.fn() };
    expect((await runScrapeJob({ ...deps, now: at('12:00') })).outcome).toBe('skipped');
    expect((await runScrapeJob({ ...deps, now: new Date('2026-12-25T12:30:00+08:00') })).outcome).toBe('skipped');
    expect(deps.fetchNavs).not.toHaveBeenCalled();
  });

  it('retries only stale funds, pushes once, and stops when all updated', async () => {
    const codes = await allCodes();
    const { store, runs } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const { line, push } = fakeLine();
    const half = codes.slice(0, Math.floor(codes.length / 2));

    // 12:15 只有一半更新 → 不推
    const fetchNavs = vi.fn(async (cs: string[]) => navsFor(cs.filter((c) => half.includes(c)), '2026/12/11'));
    let r = await runScrapeJob({ store, fetchProduct, fetchNavs, line, adminUserId: 'U1', now: at('12:15'), log: () => {}, scanEveryDays: 0 });
    expect(r).toMatchObject({ outcome: 'ran', status: 'pending', pushed: null });
    expect(fetchNavs.mock.calls[0][0]).toHaveLength(codes.length);

    // 12:30 全部更新 → 只抓剩下的、推一次、完成
    fetchNavs.mockImplementation(async (cs: string[]) => navsFor(cs, '2026/12/11'));
    r = await runScrapeJob({ store, fetchProduct, fetchNavs, line, adminUserId: 'U1', now: at('12:30'), log: () => {}, scanEveryDays: 0 });
    expect(fetchNavs.mock.calls[1][0]).toHaveLength(codes.length - half.length);
    expect(r).toMatchObject({ status: 'done', pushed: 'report' });
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0][1][0]).toContain('💎法巴人壽淨值速報');

    // 12:45 已完成 → 跳過
    expect((await runScrapeJob({ store, fetchProduct, fetchNavs, line, adminUserId: 'U1', now: at('12:45') })).outcome).toBe('skipped');
    expect(runs['2026-12-14']?.attempts).toBe(2);
  });

  it('keeps every daily NAV in history, once per date, and survives a history write failure', async () => {
    const codes = await allCodes();
    const { store, history } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const fetchNavs = vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/11'));
    await runScrapeJob({ store, fetchProduct, fetchNavs, now: at('12:15'), log: () => {}, scanEveryDays: 0 });
    expect(history[codes[0]]).toEqual({ dates: ['2026/12/11'], navs: [9.99] });
    expect(Object.keys(history)).toHaveLength(codes.length);

    // 同一天重試、日期沒推進：不重複寫
    const saveHistory = vi.spyOn(store, 'saveHistory');
    await runScrapeJob({ store, fetchProduct, fetchNavs, now: at('12:30'), force: true, log: () => {}, scanEveryDays: 0 });
    expect(await saveHistory.mock.results[0].value).toBe(0);
    expect(history[codes[0]]).toEqual({ dates: ['2026/12/11'], navs: [9.99] });
    saveHistory.mockRestore();

    // 隔天：追加一筆
    const next = new Date('2026-12-15T12:15:00+08:00');
    fetchNavs.mockImplementation(async (cs: string[]) => navsFor(cs, '2026/12/12'));
    await runScrapeJob({ store, fetchProduct, fetchNavs, now: next, log: () => {}, scanEveryDays: 0 });
    expect(history[codes[0]].dates).toEqual(['2026/12/11', '2026/12/12']);

    // 寫入失敗不影響速報
    store.saveHistory = async () => {
      throw new Error('boom');
    };
    const logs: string[] = [];
    const r = await runScrapeJob({ store, fetchProduct, fetchNavs, now: new Date('2026-12-16T12:15:00+08:00'), log: (m) => logs.push(m), scanEveryDays: 0 });
    expect(r.outcome).toBe('ran');
    expect(logs.some((l) => l.includes('淨值紀錄寫入失敗'))).toBe(true);
  });

  it('evaluates price alerts with the latest NAVs every run, and a failure does not stop the job', async () => {
    const codes = await allCodes();
    const { store } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const fetchNavs = vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/11'));
    const evaluate = vi.mocked(store.evaluateAlerts).mockResolvedValue(2);
    const logs: string[] = [];
    await runScrapeJob({ store, fetchProduct, fetchNavs, now: at('12:15'), log: (m) => logs.push(m), scanEveryDays: 0 });
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(evaluate.mock.calls[0][0][codes[0]]).toEqual({ date: '2026/12/11', nav: '9.99' });
    expect(logs).toContain('到價提醒命中 2 筆');

    evaluate.mockRejectedValue(new Error('boom'));
    const r = await runScrapeJob({ store, fetchProduct, fetchNavs, now: at('12:30'), force: true, log: (m) => logs.push(m), scanEveryDays: 0 });
    expect(r.outcome).toBe('ran');
    expect(logs.some((l) => l.includes('到價提醒評估失敗'))).toBe(true);
  });

  it('fetches performance and distributions once a day, after the report is pushed', async () => {
    const codes = await allCodes();
    const { store, perf, runs, meta, dists } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const { line } = fakeLine();
    const pages: PerfDistPages = {
      perf: { withDist: { 一年: 5.1 }, withoutDist: { 一年: -1.2 } },
      dist: { navBasis: 'baseDate', currency: '美元', frequency: '月', records: [{ baseDate: '2026/11/16', amount: 0.042, nav: 10.12 }] },
    };
    const fetchPerfDist = vi.fn(async (c: string) => {
      if (c === codes[1]) throw new Error('timeout');
      return pages;
    });
    const base = { store, fetchProduct, line, adminUserId: 'Uadmin', fetchPerfDist, perfSourceUrl: (c: string) => `https://x/${c}`, log: () => {}, scanEveryDays: 0 };

    // 還沒推播（淨值沒更新）：不抓績效
    await runScrapeJob({ ...base, fetchNavs: async () => ({ navs: {}, failed: [] }), now: at('12:15') });
    expect(fetchPerfDist).not.toHaveBeenCalled();

    // 9 成更新 → 推播，但還有代號停在舊日期：先不抓績效（2026/12/21 誤報）
    const most = codes.slice(0, Math.ceil(codes.length * 0.9));
    await runScrapeJob({ ...base, fetchNavs: vi.fn(async (cs: string[]) => navsFor(cs.filter((c) => most.includes(c)), '2026/12/11')), now: at('12:30') });
    expect(runs['2026-12-14']?.pushed).toBe(true);
    expect(fetchPerfDist).not.toHaveBeenCalled();

    // 全部更新 → 抓績效
    const fetchNavs = vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/11'));
    await runScrapeJob({ ...base, fetchNavs, now: at('12:45') });
    expect(fetchPerfDist).toHaveBeenCalledTimes(codes.length);
    expect(perf()[codes[0]]).toEqual({
      asOf: '2026/12/11',
      withDist: { 一年: 5.1 },
      withoutDist: { 一年: -1.2 },
      sourceUrl: `https://x/${codes[0]}`,
      dist: { amount: 0.042, baseDate: '2026/11/16', baseNav: 10.12, rate: 0.415, navBasis: 'baseDate', currency: '美元', count: 1, frequency: '月' },
    });
    // 失敗的那檔沒有舊資料，就不寫
    expect(perf()[codes[1]]).toBeUndefined();
    expect(runs['2026-12-14']?.perfDone).toBe(true);
    expect(meta().pendingNotices).toEqual([]);
    // 撥回公告整份存進 dists/{code}；失敗的那檔不寫
    expect(dists[codes[0]]).toEqual({ baseDates: ['2026/11/16'], payDates: [null], amounts: [0.042], navs: [10.12] });
    expect(dists[codes[1]]).toBeUndefined();
    // 隔天同樣內容：不重寫
    const saved = (store.saveDists as ReturnType<typeof vi.fn>).mock.calls.length;
    await runScrapeJob({ ...base, fetchNavs: vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/14')), now: new Date('2026-12-15T12:30:00+08:00') });
    expect((store.saveDists as ReturnType<typeof vi.fn>).mock.calls.length).toBe(saved);
  });

  it('stores the rolling three-year record for backfilled codes only', async () => {
    const codes = await allCodes();
    const { store, perf, setMeta, history } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    setMeta({ backfilled: [codes[0]] });
    for (const c of codes.slice(0, 2)) history[c] = { dates: ['2023/12/08', '2026/12/10'], navs: [9, 9] };
    const pages: PerfDistPages = { perf: { withDist: { 一年: 5 }, withoutDist: { 一年: 1 } }, dist: { navBasis: 'baseDate', records: [{ baseDate: '2026/11/16', payDate: '2026/11/17', amount: 0.9, nav: 9 }] } };
    const run = () =>
      runScrapeJob({ store, fetchProduct, fetchNavs: async (cs) => navsFor(cs, '2026/12/11'), fetchPerfDist: async () => pages, now: at('12:15'), force: true, log: () => {}, scanEveryDays: 0 });
    await run();
    expect(perf()[codes[0]].track).toEqual({ roll3y: { entries: 1, first: '2023/12/08', last: '2023/12/08', min: 10 }, streak: { months: 1, total: 0.9 } });
    expect(perf()[codes[1]].track).toBeUndefined();
    expect(perf()[codes[1]].withDist).toEqual({ 一年: 5 });
  });

  it('checks backfilled codes against the official performance once per month per code', async () => {
    const codes = await allCodes();
    const { store, meta, setMeta, history } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    setMeta({ backfilled: [codes[0], codes[1]] });
    history[codes[0]] = { dates: ['2025/12/01', '2025/12/11', '2026/12/10'], navs: [10, 10, 9.5] };
    history[codes[1]] = { dates: ['2025/12/01', '2025/12/11', '2026/12/10'], navs: [10, 10, 9.5] };
    const { line, push } = fakeLine();
    let day = 1;
    const fetchPerfDist = vi.fn(async (c: string): Promise<PerfDistPages> => {
      // codes[1] 第一天對得上，第二天抓不到（沿用舊值，不能拿來核對）
      if (c === codes[1] && day === 2) throw new Error('timeout');
      return {
        perf: { withDist: { 一年: c === codes[1] ? 0.32 : 5.1 }, withoutDist: { 一年: -0.1 } },
        dist: { navBasis: 'baseDate', currency: '美元', frequency: '月', records: [{ baseDate: '2026/11/16', amount: 0.042, nav: 10.12 }] },
      };
    });
    const logs: string[] = [];
    const base = { store, fetchProduct, line, adminUserId: 'U1', fetchPerfDist, log: (m: string) => logs.push(m), scanEveryDays: 0 };
    await runScrapeJob({ ...base, fetchNavs: vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/11')), now: at('12:30') });
    // 自算一年 =（9.99 − 10 + 0.042）÷ 10 = 0.32%：codes[0] 官網 5.1% 不符，codes[1] 官網 0.32% 對得上
    expect(logs).toContain('績效走勢核對：2 檔，不符 1 檔');
    expect(meta().pendingNotices).toEqual([expect.stringContaining(`${codes[0]} 一年：自算 0.32%，官網 5.10%（2026/12/11）`)]);
    expect(meta().trendAlerted).toEqual({ [codes[0]]: '2026-12' });
    // 隔天：通知隨速報送出，同月不再通知；codes[1] 績效沒抓到（舊值 0.32 跟新的淨值會對不上）也不核對
    day = 2;
    await runScrapeJob({ ...base, fetchNavs: vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/14')), now: new Date('2026-12-15T12:30:00+08:00') });
    expect(push.mock.calls[1][1].join('\n')).toContain('績效走勢核對不符');
    expect(meta().pendingNotices ?? []).toEqual([]);
    expect(meta().trendAlerted).toEqual({ [codes[0]]: '2026-12' });
  });

  it('at the last run (13:30) still fetches performance, but skips codes whose NAV did not advance, and logs it', async () => {
    const codes = await allCodes();
    const { store, setMeta, history, perf } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    setMeta({ backfilled: [codes[0], codes[1]] });
    for (const c of [codes[0], codes[1]]) history[c] = { dates: ['2025/12/01', '2025/12/11', '2026/12/10'], navs: [10, 10, 9.5] };
    const { line } = fakeLine();
    const fetchPerfDist = vi.fn(async (): Promise<PerfDistPages> => ({ perf: { withDist: { 一年: 99 }, withoutDist: { 一年: 99 } } }));
    const logs: string[] = [];
    const base = { store, fetchProduct, line, adminUserId: 'U1', fetchPerfDist, log: (m: string) => logs.push(m), scanEveryDays: 0 };
    // codes[0] 整天停在 12/10，其他都更新：12:30 推播但不抓績效
    const navs = vi.fn(async (cs: string[]) => navsFor(cs.filter((c) => c !== codes[0]), '2026/12/11'));
    await runScrapeJob({ ...base, fetchNavs: navs, now: at('12:30') });
    expect(fetchPerfDist).not.toHaveBeenCalled();
    // 13:30 最後一次：已推播 → status done → 抓績效；codes[0] 淨值沒更新，不核對；codes[1] 照常核對（官網 99% 不符）
    await runScrapeJob({ ...base, fetchNavs: navs, now: at('13:30') });
    expect(fetchPerfDist).toHaveBeenCalled();
    expect(perf()[codes[1]]).toBeDefined();
    expect(logs).toContain('績效走勢核對：1 檔，不符 1 檔，略過 1 檔（績效沒抓到或淨值未更新）');
  });

  it('backfills up to 10 codes a day after the push and remembers them', async () => {
    const codes = await allCodes();
    const { store, meta, history, dists } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const { line, push } = fakeLine();
    const fetchNavRange = vi.fn(async (_code: string, _to: string) => [
      { date: '2026/12/11', nav: '9.99' },
      { date: '2020/01/02', nav: '10.00' },
    ]);
    const fetchDistPage = vi.fn(async (_code: string) => ({ records: [{ baseDate: '2020/02/01', amount: 0.05 }] }));
    const base = { store, fetchProduct, line, adminUserId: 'U1', log: () => {}, scanEveryDays: 0, backfill: { fetchNavRange, fetchDistPage, delayMs: 0, retryDelayMs: 0 } };
    // 還沒推播：不回補
    await runScrapeJob({ ...base, fetchNavs: async () => ({ navs: {}, failed: [] }), now: at('12:15') });
    expect(fetchNavRange).not.toHaveBeenCalled();
    await runScrapeJob({ ...base, fetchNavs: vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/11')), now: at('12:30') });
    expect(push).toHaveBeenCalledTimes(1);
    const first = [...codes].sort().slice(0, 10);
    expect(fetchNavRange.mock.calls.map((c) => c[0])).toEqual(first);
    expect(meta().backfilled).toEqual(first);
    expect(history[first[0]].dates[0]).toBe('2020/01/02');
    expect(history[first[0]].dates.at(-1)).toBe('2026/12/11');
    expect(dists[first[0]]).toEqual({ baseDates: ['2020/02/01'], payDates: [null], amounts: [0.05], navs: [null] });
    // 隔天接著補下 10 檔
    await runScrapeJob({ ...base, fetchNavs: vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/14')), now: new Date('2026-12-15T12:30:00+08:00') });
    expect(fetchNavRange.mock.calls.slice(10).map((c) => c[0])).toEqual([...codes].sort().slice(10, 20));
  });

  it('saves the pushed run before fetching performance, so a timeout cannot cause a second push', async () => {
    const codes = await allCodes();
    const { store, runs } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const { line, push } = fakeLine();
    let seen: RunState | undefined;
    const fetchPerfDist = vi.fn(async (): Promise<PerfDistPages> => {
      seen ??= { ...runs['2026-12-14']! };
      throw new Error('slow');
    });
    const fetchNavs = async (cs: string[]) => navsFor(cs, '2026/12/11');
    await runScrapeJob({ store, fetchProduct, fetchNavs, fetchPerfDist, line, adminUserId: 'U1', now: at('12:30'), log: () => {}, scanEveryDays: 0 });
    expect(push).toHaveBeenCalledTimes(1);
    expect(seen).toMatchObject({ pushed: true, status: 'done' });
    expect(seen?.perfDone).toBeFalsy();
    expect(runs['2026-12-14']?.perfDone).toBe(true);
  });

  it('fetches performance when the run is done even without a push (quota used up)', async () => {
    const codes = await allCodes();
    const { store } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const { line, push } = fakeLine(200);
    const fetchPerfDist = vi.fn(async (): Promise<PerfDistPages> => ({ perf: { withDist: {}, withoutDist: {} } }));
    const fetchNavs = async (cs: string[]) => navsFor(cs, '2026/12/11');
    await runScrapeJob({ store, fetchProduct, fetchNavs, fetchPerfDist, line, adminUserId: 'U1', now: at('12:30'), log: () => {}, scanEveryDays: 0 });
    expect(push).not.toHaveBeenCalled();
    expect(fetchPerfDist).toHaveBeenCalledTimes(codes.length);
  });

  it('checks account profiles after the push, once a day, and queues their notices', async () => {
    const codes = await allCodes();
    const { store, runs, meta } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const { line } = fakeLine();
    const saved: Record<string, unknown> = {};
    const profiles = {
      fetchBasic: vi.fn(async () => undefined),
      fetchPdf: vi.fn(async (): Promise<Uint8Array> => {
        throw new Error('down');
      }),
      parsePdf: vi.fn(async () => undefined),
      getProfiles: async () => ({}),
      saveProfiles: async (p: Record<string, unknown>) => void Object.assign(saved, p),
    };
    const fetchNavs = async (cs: string[]) => navsFor(cs, '2026/12/11');
    await runScrapeJob({ store, fetchProduct, fetchNavs, profiles, line, adminUserId: 'U1', now: at('12:30'), log: () => {}, scanEveryDays: 0 });
    expect(profiles.fetchPdf).toHaveBeenCalled();
    expect(runs['2026-12-14']?.profilesDone).toBe(true);
    expect(meta().pendingNotices?.at(-1)).toMatch(/帳戶基本資料.*都沒抓到/);
  });

  it('reads the focus accounts\' monthly reports after the push (MONTHLY=1 ignores the 15th) and queues the diff', async () => {
    const codes = await allCodes();
    const { store, runs, meta } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const { line } = fakeLine();
    const saved: Record<string, unknown> = {};
    const monthly = {
      fetchPdf: vi.fn(async (url: string) => new TextEncoder().encode(`%PDF-${url}`)),
      parsePdf: vi.fn(async () => ({ reportDate: '2026/11/30', aum: '1 億台幣', vol1y: 10, allocation: [{ name: '現金', pct: 100 }], holdings: [], dists: [] })),
      getFocus: async () => ['DMA112'],
      getMonthly: async () => ({}),
      saveMonthly: async (m: Record<string, unknown>) => void Object.assign(saved, m),
    };
    const fetchNavs = async (cs: string[]) => navsFor(cs, '2026/12/11');
    // 12/14：還不到 15 日，平常不抓
    await runScrapeJob({ store, fetchProduct, fetchNavs, monthly, line, adminUserId: 'U1', now: at('12:30'), log: () => {}, scanEveryDays: 0 });
    expect(monthly.fetchPdf).not.toHaveBeenCalled();
    expect(runs['2026-12-14']?.monthlyDone).toBe(true);
    await runScrapeJob({ store, fetchProduct, fetchNavs, monthly, monthlyNow: true, force: true, line, adminUserId: 'U1', now: at('12:30'), log: () => {}, scanEveryDays: 0 });
    // DMA112 與同帳戶的 DMA113 各讀一份（淨重逐代號列）
    expect(monthly.fetchPdf).toHaveBeenCalledTimes(2);
    expect(Object.keys(saved)).toEqual(['DMA112']);
    expect(meta().pendingNotices?.at(-1)).toMatch(/📊 .*月報（2026\/11）已讀入/);
  });

  it('reminds the admin for one week from December 1 to add next year\'s holiday table, then daily once the year has started', async () => {
    const codes = await allCodes();
    const run = async (now: string, navDate: string) => {
      const { store } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
      const { line, push } = fakeLine();
      const fetchNavs = async (cs: string[]) => navsFor(cs, navDate);
      await runScrapeJob({ store, fetchProduct, fetchNavs, line, adminUserId: 'U1', now: new Date(`${now}T12:30:00+08:00`), log: () => {}, scanEveryDays: 0 });
      return (push.mock.calls[0]?.[1] ?? []).join('\n');
    };
    // 2028/11/30（四）還不提醒；12/1（五）～12/7 提醒 2029；12/8（五）停
    expect(await run('2028-11-30', '2028/11/28')).not.toContain('假日表');
    expect(await run('2028-12-01', '2028/11/29')).toContain('請補 2029 年（民國 118 年）假日表');
    expect(await run('2028-12-07', '2028/12/05')).toContain('請補 2029 年（民國 118 年）假日表');
    expect(await run('2028-12-08', '2028/12/06')).not.toContain('假日表');
    // 過了年還沒補：每天提醒
    expect(await run('2029-01-02', '2028/12/29')).toContain('請補 2029 年（民國 118 年）假日表');
  });

  it('keeps old values for failed funds, warns the admin next day when all fail, and PERF=1 forces a run', async () => {
    const codes = await allCodes();
    const { store, perf, meta } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const old: FundPerf = { asOf: '2026/12/09', withDist: { 一年: 1 }, withoutDist: { 一年: 1 }, sourceUrl: 'u' };
    await store.savePerf({ [codes[0]]: old });
    const fetchPerfDist = vi.fn(async (): Promise<PerfDistPages> => {
      throw new Error('down');
    });
    const fetchNavs = async (cs: string[]) => navsFor(cs, '2026/12/11');
    await runScrapeJob({ store, fetchProduct, fetchNavs, fetchPerfDist, perfNow: true, force: true, log: () => {}, scanEveryDays: 0 });
    expect(fetchPerfDist).toHaveBeenCalledTimes(codes.length);
    expect(perf()[codes[0]]).toEqual(old);
    expect(meta().pendingNotices?.[0]).toMatch(/績效資料未更新/);
  });

  it('sends a failure notice at 13:30 when not updated', async () => {
    const codes = await allCodes();
    const { store } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const { line, push } = fakeLine();
    const fetchNavs = vi.fn(async () => ({ navs: {}, failed: codes }));
    const r = await runScrapeJob({ store, fetchProduct, fetchNavs, line, adminUserId: 'U1', now: at('13:30'), log: () => {}, scanEveryDays: 0 });
    expect(r).toMatchObject({ status: 'failed', pushed: 'failure-notice' });
    expect(push.mock.calls[0][1][0]).toContain('抓取未完成');
    expect(push.mock.calls[0][1][0]).toContain(`未更新：${codes.slice(0, 30).join('、')}`);
  });

  it('appends the cause to crash reasons', () => {
    const cause = Object.assign(new Error('getaddrinfo ENOTFOUND cardif.moneydj.com'), { code: 'ENOTFOUND' });
    expect(errorText(new TypeError('fetch failed', { cause }))).toBe('fetch failed：getaddrinfo ENOTFOUND cardif.moneydj.com (ENOTFOUND)');
    expect(errorText(new Error('plain'))).toBe('plain');
    expect(errorText('x')).toBe('x');
  });

  it('caps the stale code list at 30', () => {
    const many = Array.from({ length: 35 }, (_, i) => `DMA${String(i + 1).padStart(3, '0')}`);
    expect(staleLine(many)).toBe(`未更新：${many.slice(0, 30).join('、')} 等 35 檔`);
    expect(staleLine(['DMA001', 'DMA002'])).toBe('未更新：DMA001、DMA002');
  });

  it('pushes a crash notice once a day when the job throws, and rethrows', async () => {
    const { store, runs } = memoryStore();
    const { line, push } = fakeLine();
    const broken = async (c: string) => ({ ...(await fetchProduct(c)), funds: [], others: 0 });
    const run = (hhmm: string) => runScrapeJob({ store, fetchProduct: broken, fetchNavs: vi.fn(), line, adminUserId: 'U1', now: at(hhmm), log: () => {}, scanEveryDays: 0, emptyRetryMs: 0 });
    await expect(run('12:15')).rejects.toThrow(/保單頁沒有任何標的/);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0][1][0]).toMatch(/^⚠️ 法巴淨值排程出錯（2026-12-14 12:15）\n保單頁沒有任何標的/);
    expect(push.mock.calls[0][1][0]).toContain('13:30 前每 15 分鐘會自動重試');
    // 鎖過期後重試仍出錯：不再推
    await expect(run('12:30')).rejects.toThrow();
    expect(push).toHaveBeenCalledTimes(1);
    expect(runs['2026-12-14']?.crashNotified).toBe(true);
  });

  it('re-fetches only the blank product pages once and carries on without a crash notice (2026/12/24)', async () => {
    const { store } = memoryStore();
    const { line, push } = fakeLine();
    const calls: Record<string, number> = {};
    const flaky = async (c: string) => {
      calls[c] = (calls[c] ?? 0) + 1;
      const page = await fetchProduct(c);
      return c !== 'UA0093' && calls[c] === 1 ? { ...page, funds: [], others: 0, excerpt: '長度 99' } : page;
    };
    const logs: string[] = [];
    const r = await runScrapeJob({
      store, fetchProduct: flaky, fetchNavs: async (cs) => ({ navs: navsFor(cs, '2026/12/11').navs, failed: [] }),
      line, adminUserId: 'U1', now: at('12:15'), log: (m) => void logs.push(m), scanEveryDays: 0, emptyRetryMs: 0,
    });
    expect(r).toMatchObject({ outcome: 'ran', status: 'done', pushed: 'report' });
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0][1].join('\n')).not.toContain('排程出錯');
    expect(calls.UA0093).toBe(1);
    expect(calls.UA0054).toBe(2);
    expect(logs.filter((l) => l.includes('保單頁空白，長度 99'))).toHaveLength(3);
    expect(logs.some((l) => l.includes('都恢復正常'))).toBe(true);
  });

  it('logs the page excerpt on both attempts when the pages stay blank', async () => {
    const { store } = memoryStore();
    const logs: string[] = [];
    const blank = async (c: string) => ({ code: c, title: '', funds: [], others: 0, excerpt: '系統維護中' });
    await expect(
      runScrapeJob({ store, fetchProduct: blank, fetchNavs: vi.fn(), now: at('12:15'), log: (m) => void logs.push(m), scanEveryDays: 0, emptyRetryMs: 0 }),
    ).rejects.toThrow(/保單頁沒有任何標的/);
    expect(logs.filter((l) => l.includes('系統維護中'))).toHaveLength(6);
  });

  it('skips discovery for the week when a listed page is blank, so existing products are not taken as new', async () => {
    const { store, meta } = memoryStore();
    const seen = new Set<string>();
    const configured = new Set(PRODUCTS.map((p) => p.code));
    const flaky = async (c: string) => {
      if (!configured.has(c)) throw new Error('404');
      const page = await fetchProduct(c);
      if (seen.has(c)) return page;
      seen.add(c);
      return { code: c, title: '', funds: [], others: 0 };
    };
    const titles = await Promise.all(PRODUCTS.map(async (p) => seriesNameFromTitle((await fetchProduct(p.code)).title)));
    const r = await runScrapeJob({
      store, fetchProduct: flaky, fetchProductList: async () => titles, fetchNavs: async (cs) => navsFor(cs, '2026/12/11'),
      now: at('12:15'), log: () => {}, scanEveryDays: 7, emptyRetryMs: 0,
    });
    expect(r).toMatchObject({ outcome: 'ran', status: 'done' });
    expect(meta().autoProducts).toEqual([]);
    expect(meta().reportedSkipped).toEqual([]);
  });

  it('summarises a blank page without scripts', () => {
    const e = pageExcerpt('<html><head><script>var secret=1</script></head><body>\n <h3>系統</h3> 維護中</body></html>');
    expect(e).toContain('文字：系統 維護中');
    expect(e).toMatch(/^長度 \d+；開頭：<html>/);
  });

  it('does not push a crash notice on manual FORCE runs', async () => {
    const { store } = memoryStore();
    const { line, push } = fakeLine();
    const broken = async (c: string) => ({ ...(await fetchProduct(c)), funds: [], others: 0 });
    await expect(runScrapeJob({ store, fetchProduct: broken, fetchNavs: vi.fn(), line, adminUserId: 'U1', force: true, log: () => {}, scanEveryDays: 0, emptyRetryMs: 0 })).rejects.toThrow();
    expect(push).not.toHaveBeenCalled();
  });

  it('does not push when the monthly quota is used up', async () => {
    const { store } = memoryStore();
    const { line, push } = fakeLine(200);
    const fetchNavs = vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/11'));
    const r = await runScrapeJob({ store, fetchProduct, fetchNavs, line, adminUserId: 'U1', now: at('12:15'), log: () => {}, scanEveryDays: 0 });
    expect(r).toMatchObject({ status: 'done', pushed: null });
    expect(push).not.toHaveBeenCalled();
  });

  it('reports added and removed funds with the next push, then clears them', async () => {
    const codes = await allCodes();
    const { store, meta, setMeta } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    // 上次目錄：少了 DMA129，多了已下架的 DMA001
    const pages = await Promise.all(PRODUCTS.map((p) => fetchProduct(p.code)));
    const prev = buildCatalog(PRODUCTS, pages);
    const old = prev.funds.get('DMA128')!;
    prev.funds.delete('DMA129');
    prev.funds.set('DMA001', { ...old, code: 'DMA001' });
    setMeta({ catalog: catalogToJSON(prev) });

    const { line, push } = fakeLine();
    const fetchNavs = vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/11'));
    const r = await runScrapeJob({ store, fetchProduct, fetchNavs, line, adminUserId: 'U1', now: at('12:15'), log: () => {}, scanEveryDays: 0 });
    expect(r).toMatchObject({ pushed: 'report' });
    const sent = push.mock.calls[0][1];
    expect(sent.at(-1)).toContain('🆕新增標的');
    expect(sent.at(-1)).toContain('DMA129');
    expect(sent.at(-1)).toContain('⚠️下架標的');
    expect(sent.at(-1)).toContain('DMA001');
    expect(meta().pendingNotices).toEqual([]);
  });

  it('keeps notices pending until a push succeeds', async () => {
    const codes = await allCodes();
    const { store, meta, setMeta } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    setMeta({ pendingNotices: ['🆕新增標的\nDMA130 測試'] });
    const fetchNavs = vi.fn(async () => ({ navs: {}, failed: [] as string[] }));
    await runScrapeJob({ store, fetchProduct, fetchNavs, now: at('12:15'), log: () => {}, scanEveryDays: 0 });
    expect(meta().pendingNotices).toEqual(['🆕新增標的\nDMA130 測試']);
  });

  it('refuses to treat an empty product page as delisting everything', async () => {
    const { store } = memoryStore();
    const emptyFirst = async (c: string) => (c === 'UA0054' ? { code: c, title: 'x', funds: [] } : fetchProduct(c));
    await expect(
      runScrapeJob({ store, fetchProduct: emptyFirst, fetchNavs: vi.fn(), now: at('12:15'), log: () => {}, emptyRetryMs: 0, scanEveryDays: 0 }),
    ).rejects.toThrow('UA0054');
  });

  it('keeps going when a product page has only mutual funds or ETFs', async () => {
    const codes = await allCodes();
    const { store } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const fundsOnly = async (c: string) => (c === 'UA0072' ? { code: c, title: 'x', funds: [], others: 40 } : fetchProduct(c));
    const fetchNavs = vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/11'));
    const r = await runScrapeJob({ store, fetchProduct: fundsOnly, fetchNavs, now: at('12:15'), log: () => {}, scanEveryDays: 0 });
    expect(r.outcome).toBe('ran');
  });

  it('runs a weekly scan of unlisted products and reports each new code once', async () => {
    const codes = await allCodes();
    const { store, meta } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const D1 = '（投資帳戶之資產撥回機制來源可能為本金且撥回率或撥回金額非固定）';
    const withExtra = async (c: string) => {
      if (c === 'UA0099')
        return { code: c, title: '法商法國巴黎人壽新保單變額年金保險', funds: [{ code: 'DMA140', currency: '美元', rawName: `法國巴黎人壽新帳戶投資帳戶(委託富達投信運用操作)-月撥現${D1}*` }] };
      return fetchProduct(c);
    };
    const { line, push } = fakeLine();
    const fetchNavs = vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/11'));
    await runScrapeJob({ store, fetchProduct: withExtra, fetchNavs, line, adminUserId: 'U1', now: at('12:15'), log: () => {} });
    expect(push.mock.calls[0][1].at(-1)).toContain('UA0099');
    expect(meta().reportedUnlisted).toEqual(['DMA140']);
    expect(meta().lastScanDate).toBe('2026-12-14');
  });

  it('auto-adds new products from the official product list', async () => {
    const codes = await allCodes();
    const { store, meta } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const D1 = '（投資帳戶之資產撥回機制來源可能為本金且撥回率或撥回金額非固定）';
    const fund = (code: string) => ({ code, currency: '美元', rawName: `法國巴黎人壽新帳戶投資帳戶(委託富達投信運用操作)-月撥現${D1}*` });
    const pages: Record<string, { code: string; title: string; funds: ReturnType<typeof fund>[]; others?: number }> = {
      UA0099: { code: 'UA0099', title: '法商法國巴黎人壽新保單變額年金保險', funds: [fund('DMA140')] },
      UA0098: { code: 'UA0098', title: '法商法國巴黎人壽新保單外幣變額年金保險（乙型）', funds: [fund('DMA141')] },
      UA0097: { code: 'UA0097', title: '法商法國巴黎人壽純基金變額年金保險', funds: [], others: 30 },
    };
    const withExtra = async (c: string) => pages[c] ?? fetchProduct(c);
    const fetchProductList = async () => ['豐收富利', '新滿威利', '新保單', '純基金', '只有壽險'];
    const { line, push } = fakeLine();
    const fetchNavs = vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/11'));
    await runScrapeJob({ store, fetchProduct: withExtra, fetchProductList, fetchNavs, line, adminUserId: 'U1', now: at('12:15'), log: () => {} });
    expect(meta().autoProducts).toEqual([{ code: 'UA0099', name: '新保單' }]);
    expect(fetchNavs.mock.calls[0][0]).toContain('DMA140');
    const note = push.mock.calls[0][1].at(-1) as string;
    expect(note).toContain('《新保單》1 檔');
    expect(note).toContain('未加入：純基金、只有壽險');
    expect(note).not.toContain('UA0099');
    expect(note).toContain('UA0098');
    expect(meta().reportedSkipped).toEqual(['純基金', '只有壽險']);
  });

  it('skips discovery for the week when a listed product page cannot be read', async () => {
    const codes = await allCodes();
    const { store, meta } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    let calls = 0;
    // UA0054 第一次讀取失敗（探索時），之後正常
    const flaky = async (c: string) => {
      if (c === 'UA0054' && calls++ === 0) throw new Error('timeout');
      return fetchProduct(c);
    };
    const logs: string[] = [];
    const fetchNavs = vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/11'));
    await runScrapeJob({ store, fetchProduct: flaky, fetchProductList: async () => ['豐收富利'], fetchNavs, now: at('12:15'), log: (m) => logs.push(m) });
    expect(logs.some((l) => l.includes('本週略過'))).toBe(true);
    expect(meta().reportedSkipped ?? []).toEqual([]);
    expect(meta().autoProducts ?? []).toEqual([]);
  });
});
