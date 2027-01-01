import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { handleApi, PRIVATE_CACHE, type ApiData, type ApiDeps, type CardStore } from '../src/api/api.js';
import { chartHeight, nameSize, renderCard } from '../src/cardgen/render.js';
import { CARD_SOURCE, CARD_TREND_SOURCE, cardAvailability, cardKey, cardTrend, cardView } from '../src/cardgen/view.js';
import { PRODUCTS } from '../src/config.js';
import { memoryAlertStore } from '../src/webhook/alert-store.js';
import { DEFAULT_APP_CONFIG } from '../src/core/app-config.js';
import { buildCatalog, catalogFromJSON, catalogToJSON } from '../src/core/report.js';
import type { DistHistory } from '../src/core/dists.js';
import type { NavHistory } from '../src/core/history.js';
import { periodReturn } from '../src/core/trend.js';
import type { NavPoint } from '../src/core/types.js';
import { parseProductPage } from '../src/scraper/parse.js';

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const pages = ['UA0054', 'UA0093', 'UA0078', 'UA0053', 'UA0081', 'UA0080', 'UA0072'].map((c) => parseProductPage(c, fx(`${c.toLowerCase()}.html`)));
const catalog = catalogFromJSON(JSON.parse(JSON.stringify(catalogToJSON(buildCatalog(PRODUCTS, pages)))));
const navs: Record<string, NavPoint> = Object.fromEntries([...catalog.funds.keys()].map((c) => [c, { date: '2026/12/10', nav: '9.31' }]));
const perf = {
  DMA118: { asOf: '2026/12/09', withDist: { 一年: 5.1 }, withoutDist: { 一年: -1.2 }, dist: { amount: 0.042, baseDate: '2026/11/16', baseNav: 10.12 } },
  DMA119: { asOf: '2026/12/09', withDist: { 一年: 5.0 }, withoutDist: { 一年: 5.0 } },
};
const data: ApiData = { catalog, navs, perf };

describe('card view', () => {
  it('prints NAV, distribution rate (amount ÷ base-date NAV) and one-year returns', () => {
    const v = cardView(data, 'DMA118', { dist: true, perf: true, trend: false })!;
    expect(v.kicker).toBe('DMA118 月撥現｜DMA119 轉投入｜美元');
    expect(v.nav).toBe('9.31');
    expect(v.dist).toEqual({ label: 'DMA118 月撥現', rate: '0.415%', baseDate: '2026/11/16' });
    expect(v.perf).toEqual({ withDist: '+5.10%', withoutDist: '-1.20%', asOf: '2026/12/09' });
    expect(v.source).toBe(CARD_SOURCE);
    expect(JSON.stringify(v)).not.toMatch(/個人整理|非官方/);
  });

  it('uses the sibling distribution for 轉投入, honours switches and skips missing data', () => {
    expect(cardView(data, 'DMA119', { dist: true, perf: true, trend: false })!.dist?.label).toBe('DMA118 月撥現');
    expect(cardView(data, 'DMA119', { dist: true, perf: true, trend: false })!.perf?.withDist).toBe('+5.00%');
    const off = cardView(data, 'DMA118', { dist: false, perf: false, trend: false })!;
    expect(off.dist).toBeUndefined();
    expect(off.perf).toBeUndefined();
    expect(cardAvailability(data, 'DMA118')).toEqual({ dist: true, perf: true, trend: false });
    expect(cardAvailability({ ...data, perf: {} }, 'DMA118')).toEqual({ dist: false, perf: false, trend: false });
    expect(cardView({ ...data, navs: {} }, 'DMA118', { dist: true, perf: true, trend: false })).toBeUndefined();
  });

  it('availability and view pick the same one-year perf (own perf without 一年 falls back to the sibling)', () => {
    const young = { ...data, perf: { DMA118: { asOf: '2026/12/09', withDist: { 六個月: 2 }, withoutDist: { 六個月: 1 } }, DMA119: perf.DMA119 } };
    expect(cardAvailability(young, 'DMA118').perf).toBe(true);
    expect(cardView(young, 'DMA118', { dist: true, perf: true, trend: false })!.perf?.withDist).toBe('+5.00%');
    const half = { ...data, perf: { DMA118: { withDist: { 一年: 3 }, withoutDist: {} } } };
    expect(cardAvailability(half, 'DMA118').perf).toBe(false);
    expect(cardView(half, 'DMA118', { dist: true, perf: true, trend: false })!.perf).toBeUndefined();
  });

  it('shrinks long account names so the card keeps its footer', async () => {
    expect(nameSize('中信-豐收富利3 AB雙核心')).toBe(84);
    expect(nameSize('一'.repeat(25))).toBe(68);
    expect(nameSize('一'.repeat(40))).toBe(56);
    const v = { ...cardView(data, 'DMA118', { dist: true, perf: true, trend: false })!, name: '一二三四五六七八九十'.repeat(4) };
    const png = await renderCard(v);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1080, 1350]);
  }, 20_000);

  it('cache key changes with switches and data dates, not otherwise', () => {
    const k = (d: ApiData, o = { dist: true, perf: true, trend: false }) => cardKey(cardView(d, 'DMA118', o)!);
    expect(k(data)).toBe(k(data));
    expect(k(data)).not.toBe(k(data, { dist: false, perf: true, trend: false }));
    expect(k(data)).not.toBe(k({ ...data, navs: { ...navs, DMA118: { date: '2026/12/11', nav: '9.31' } } }));
    expect(k(data)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('renders a 1080×1350 PNG with the bundled Chinese font', async () => {
    const png = await renderCard(cardView(data, 'DMA118', { dist: true, perf: true, trend: false })!);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1080, 1350]);
    expect(png.length).toBeLessThan(1024 * 1024); // LINE 預覽圖上限 1MB
  }, 20_000);
});

/** 2025/11/03 起每個工作天一筆、每月 1 日撥回 0.05；最後一天 2026/12/10 */
function trendData(from = Date.UTC(2025, 10, 3)) {
  const h = { dates: [] as string[], navs: [] as number[] };
  const d = { baseDates: [] as string[], payDates: [] as string[], amounts: [] as number[], navs: [] as null[] };
  for (let t = from, k = 0; t <= Date.UTC(2026, 11, 10); t += 86400_000) {
    const day = new Date(t);
    const s = day.toISOString().slice(0, 10).replaceAll('-', '/');
    if (s.endsWith('/01')) (d.baseDates.push(s), d.payDates.push(s), d.amounts.push(0.05), d.navs.push(null));
    if (day.getUTCDay() % 6 === 0) continue;
    h.dates.push(s);
    h.navs.push(+(10 + Math.sin(k++ / 30)).toFixed(2));
  }
  return { h, d };
}
const official = (h: NavHistory, d?: DistHistory) => {
  const p = periodReturn(h, d, '1y')!;
  const r = (n: number) => Math.round(n * 100) / 100;
  return { asOf: '2026/12/10', withDist: { 一年: r(p.withDist), 成立以來: 20 }, withoutDist: { 一年: r(p.withoutDist), 成立以來: 3.5 } };
};
const ALL = { dist: true, perf: true, trend: true };

describe('one-year chart on the card', () => {
  const { h, d } = trendData();
  const p = official(h, d);

  it('draws one year of both returns and ends at the official one-year figures', () => {
    const t = cardTrend(p, h, d)!;
    expect([t.from, t.to, t.noDist]).toEqual(['2025/12/10', '2026/12/10', false]);
    expect([t.withDist[0], t.withoutDist[0]]).toEqual([0, 0]);
    expect([t.withDist.at(-1), t.withoutDist.at(-1)]).toEqual([p.withDist.一年, p.withoutDist.一年]);
    expect(t.since).toEqual({ withDist: '+20.00%', withoutDist: '+3.50%' });
  });

  it('accepts official figures that lag one NAV day, and refuses figures that do not match', () => {
    const cut = { dates: h.dates.slice(0, -1), navs: h.navs.slice(0, -1) };
    expect(cardTrend(official(cut, d), h, d)?.to).toBe('2026/12/09');
    expect(cardTrend({ ...p, withDist: { 一年: p.withDist.一年 + 0.5 } }, h, d)).toBeUndefined();
    // 撥回紀錄缺漏：含撥回對不上，不能畫成「累積型」
    expect(cardTrend(p, h, undefined)).toBeUndefined();
  });

  it('has no chart for accounts younger than one year or without history', () => {
    const young = trendData(Date.UTC(2026, 8, 21));
    expect(cardTrend(p, young.h, young.d)).toBeUndefined();
    expect(cardTrend({ asOf: '2026/12/10', withDist: { 成立以來: 1 }, withoutDist: { 成立以來: 1 } }, h, d)).toBeUndefined();
    expect(cardTrend(p, undefined, d)).toBeUndefined();
    // 中間缺漏：期初、期末都在，終點對得上官網，但剩下的點太少
    const keep = (_: unknown, i: number) => i % 10 === 0 || i > h.dates.length - 3 || h.dates[i] === '2025/12/10';
    const sparse = { dates: h.dates.filter(keep), navs: h.navs.filter(keep) };
    expect(periodReturn(sparse, d, '1y')!.withDist).toBeCloseTo(p.withDist.一年, 1);
    expect(cardTrend(p, sparse, d)).toBeUndefined();
  });

  it('prints the warning and source on the image, forces one-year returns, and leaves the card without chart unchanged', async () => {
    const t = cardTrend(p, h, d)!;
    const withPerf = { ...data, perf: { ...perf, DMA118: { ...perf.DMA118, ...p } } };
    const v = cardView(withPerf, 'DMA118', { ...ALL, perf: false }, t)!;
    expect(v.perf?.withDist).toBeTruthy();
    expect(v.warning).toBe('以往之投資績效不保證未來之投資收益。撥回機制來源可能為本金，且撥回率或撥回金額非固定。');
    expect(v.source).toBe(CARD_TREND_SOURCE);
    const off = cardView(withPerf, 'DMA118', { ...ALL, trend: false }, t)!;
    expect(off).toEqual(cardView(withPerf, 'DMA118', { ...ALL, trend: false }));
    expect([off.trend, off.warning, off.source]).toEqual([undefined, undefined, CARD_SOURCE]);
    expect(cardKey(v)).not.toBe(cardKey(off));
    const png = await renderCard(v);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1080, 1620]);
    expect(png.length).toBeLessThan(1024 * 1024);
  }, 20_000);

  it('accumulating accounts have one line and no distribution warning; long names shrink the chart, not the NAV', () => {
    const acc = cardTrend(official(h), h, undefined)!;
    expect(acc.noDist).toBe(true);
    const withPerf = { ...data, perf: { DMA118: official(h) } };
    const v = cardView(withPerf, 'DMA118', ALL, acc)!;
    expect(v.warning).toBe('以往之投資績效不保證未來之投資收益。');
    // 圖卡上有當次撥回率時，撥回警語一定要在
    const withDist = { ...data, perf: { DMA118: { ...official(h), dist: perf.DMA118.dist } } };
    expect(cardView(withDist, 'DMA118', ALL, acc)!.warning).toContain('撥回金額非固定');
    expect(chartHeight({ ...v, name: '一'.repeat(40) })).toBeLessThan(chartHeight({ ...v, name: '短名' }));
    expect(chartHeight({ ...v, name: '一'.repeat(40) })).toBeGreaterThanOrEqual(180);
  });
});

describe('card API', () => {
  function deps(cards?: CardStore): ApiDeps {
    return {
      loadData: async () => data,
      getConfig: async () => DEFAULT_APP_CONFIG,
      getHistory: async () => undefined,
      users: { getSubs: async () => ({ codes: [], series: [] }), setSubs: async () => {} },
      ensureUser: async () => {},
      verify: async (t) => (t === 'good' ? { userId: 'U1', exp: 9e9 } : undefined),
      recordOpen: async () => {},
      alerts: memoryAlertStore().store,
      cards,
    };
  }
  const store = () => {
    const saved = new Map<string, Buffer>();
    return {
      saved,
      url: (k: string) => `https://storage.example/cards/${k}.png`,
      exists: async (k: string) => saved.has(k),
      save: async (k: string, png: Buffer) => void saved.set(k, png),
      render: vi.fn(async () => Buffer.from('png')),
    };
  };
  const get = (d: ApiDeps, path: string, q = '', token = 'good') =>
    handleApi({ method: 'GET', path, query: new URLSearchParams(q), authorization: `Bearer ${token}` }, d);

  it('needs login, renders once per content and returns a public URL', async () => {
    const s = store();
    const d = deps(s);
    expect((await get(d, '/api/me/cards/DMA118', '', 'bad')).status).toBe(401);
    const r = await get(d, '/api/me/cards/DMA118');
    expect(r.status).toBe(200);
    expect(r.headers['Cache-Control']).toBe(PRIVATE_CACHE);
    const b = JSON.parse(r.body);
    expect(b.url).toMatch(/^https:\/\/storage\.example\/cards\/[0-9a-f]{32}\.png$/);
    expect(b.available).toEqual({ dist: true, perf: true, trend: false });
    await get(d, '/api/me/cards/DMA118');
    expect(s.render).toHaveBeenCalledTimes(1);
    const off = JSON.parse((await get(d, '/api/me/cards/DMA118', 'dist=0')).body);
    expect(off.url).not.toBe(b.url);
    expect(s.render).toHaveBeenCalledTimes(2);
  });

  it('adds the chart only when asked (trend=1), and still makes the card when history cannot be read', async () => {
    const { h, d } = trendData();
    const withPerf = { ...data, perf: { ...perf, DMA118: { ...perf.DMA118, ...official(h, d) } } };
    const full = { ...deps(store()), loadData: async () => withPerf, getHistory: async () => h, getDists: async () => d };
    const body = async (x: ApiDeps, q = '') => JSON.parse((await get(x, '/api/me/cards/DMA118', q)).body);
    const plain = await body(full);
    expect([plain.available.trend, plain.height]).toEqual([true, 1350]);
    const chart = await body(full, 'perf=0&trend=1');
    expect(chart.height).toBe(1620);
    expect(chart.url).not.toBe(plain.url);
    const broken = await body({ ...full, getHistory: async () => Promise.reject(new Error('x')) }, 'trend=1');
    expect([broken.available.trend, broken.height]).toEqual([false, 1350]);
  });

  it('answers 503 without a bucket and 404 for unknown funds', async () => {
    expect((await get(deps(), '/api/me/cards/DMA118')).status).toBe(503);
    expect((await get(deps(store()), '/api/me/cards/DMA999')).status).toBe(404);
  });
});
