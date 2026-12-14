import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { isTradingDay, taipeiNow } from '../src/core/calendar.js';
import type { NavPoint } from '../src/core/types.js';
import { runScrapeJob, type RunState, type Store } from '../src/job/scrape-job.js';
import type { LineClient } from '../src/line/client.js';
import { parseProductPage } from '../src/scraper/parse.js';

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const fetchProduct = async (c: string) => parseProductPage(c, fx(`${c.toLowerCase()}.html`));

function memoryStore(initial: Record<string, NavPoint> = {}) {
  let snapshot = { ...initial };
  const runs: Record<string, RunState | undefined> = {};
  const store: Store = {
    getSnapshot: async () => ({ ...snapshot }),
    saveSnapshot: async (f) => void (snapshot = { ...f }),
    archive: async () => {},
    lockRun: async (date, now) => {
      const cur = runs[date];
      if (cur && (cur.status === 'done' || cur.status === 'failed')) return null;
      if (cur?.status === 'running' && now - cur.lockedAt < 600_000) return null;
      return (runs[date] = cur ? { ...cur, status: 'running', lockedAt: now } : { attempts: 0, pushed: false, status: 'running', lockedAt: now });
    },
    saveRun: async (d, s) => void (runs[d] = { ...s }),
    getUserSubs: async () => undefined,
  };
  return { store, runs, snap: () => snapshot };
}

function fakeLine(used = 0) {
  const push = vi.fn(async (_to: string, _texts: string[]) => {});
  const line: LineClient = { push, reply: vi.fn(), quotaConsumption: async () => used, quota: async () => 200 };
  return { line, push };
}

// 2026/12/14（一）台北時間
const at = (hhmm: string) => new Date(`2026-12-14T${hhmm}:00+08:00`);
const allCodes = async () => {
  const pages = await Promise.all(['UA0054', 'UA0093', 'UA0078', 'UA0053', 'UA0081'].map(fetchProduct));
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
    let r = await runScrapeJob({ store, fetchProduct, fetchNavs, line, adminUserId: 'U1', now: at('12:15'), log: () => {} });
    expect(r).toMatchObject({ outcome: 'ran', status: 'pending', pushed: null });
    expect(fetchNavs.mock.calls[0][0]).toHaveLength(codes.length);

    // 12:30 全部更新 → 只抓剩下的、推一次、完成
    fetchNavs.mockImplementation(async (cs: string[]) => navsFor(cs, '2026/12/11'));
    r = await runScrapeJob({ store, fetchProduct, fetchNavs, line, adminUserId: 'U1', now: at('12:30'), log: () => {} });
    expect(fetchNavs.mock.calls[1][0]).toHaveLength(codes.length - half.length);
    expect(r).toMatchObject({ status: 'done', pushed: 'report' });
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0][1][0]).toContain('💎法巴人壽淨值速報');

    // 12:45 已完成 → 跳過
    expect((await runScrapeJob({ store, fetchProduct, fetchNavs, line, adminUserId: 'U1', now: at('12:45') })).outcome).toBe('skipped');
    expect(runs['2026-12-14']?.attempts).toBe(2);
  });

  it('sends a failure notice at 13:30 when not updated', async () => {
    const codes = await allCodes();
    const { store } = memoryStore(Object.fromEntries(codes.map((c) => [c, { date: '2026/12/10', nav: '9.00' }])));
    const { line, push } = fakeLine();
    const fetchNavs = vi.fn(async () => ({ navs: {}, failed: codes }));
    const r = await runScrapeJob({ store, fetchProduct, fetchNavs, line, adminUserId: 'U1', now: at('13:30'), log: () => {} });
    expect(r).toMatchObject({ status: 'failed', pushed: 'failure-notice' });
    expect(push.mock.calls[0][1][0]).toContain('抓取未完成');
  });

  it('does not push when the monthly quota is used up', async () => {
    const { store } = memoryStore();
    const { line, push } = fakeLine(200);
    const fetchNavs = vi.fn(async (cs: string[]) => navsFor(cs, '2026/12/11'));
    const r = await runScrapeJob({ store, fetchProduct, fetchNavs, line, adminUserId: 'U1', now: at('12:15'), log: () => {} });
    expect(r).toMatchObject({ status: 'done', pushed: null });
    expect(push).not.toHaveBeenCalled();
  });
});
