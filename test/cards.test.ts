import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { handleApi, PRIVATE_CACHE, type ApiData, type ApiDeps, type CardStore } from '../src/api/api.js';
import { nameSize, renderCard } from '../src/cardgen/render.js';
import { CARD_SOURCE, cardAvailability, cardKey, cardView } from '../src/cardgen/view.js';
import { PRODUCTS } from '../src/config.js';
import { memoryAlertStore } from '../src/webhook/alert-store.js';
import { DEFAULT_APP_CONFIG } from '../src/core/app-config.js';
import { buildCatalog, catalogFromJSON, catalogToJSON } from '../src/core/report.js';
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
    const v = cardView(data, 'DMA118', { dist: true, perf: true })!;
    expect(v.kicker).toBe('DMA118 月撥現｜DMA119 轉投入｜美元');
    expect(v.nav).toBe('9.31');
    expect(v.dist).toEqual({ label: 'DMA118 月撥現', rate: '0.415%', baseDate: '2026/11/16' });
    expect(v.perf).toEqual({ withDist: '+5.10%', withoutDist: '-1.20%', asOf: '2026/12/09' });
    expect(v.source).toBe(CARD_SOURCE);
    expect(JSON.stringify(v)).not.toMatch(/個人整理|非官方/);
  });

  it('uses the sibling distribution for 轉投入, honours switches and skips missing data', () => {
    expect(cardView(data, 'DMA119', { dist: true, perf: true })!.dist?.label).toBe('DMA118 月撥現');
    expect(cardView(data, 'DMA119', { dist: true, perf: true })!.perf?.withDist).toBe('+5.00%');
    const off = cardView(data, 'DMA118', { dist: false, perf: false })!;
    expect(off.dist).toBeUndefined();
    expect(off.perf).toBeUndefined();
    expect(cardAvailability(data, 'DMA118')).toEqual({ dist: true, perf: true });
    expect(cardAvailability({ ...data, perf: {} }, 'DMA118')).toEqual({ dist: false, perf: false });
    expect(cardView({ ...data, navs: {} }, 'DMA118', { dist: true, perf: true })).toBeUndefined();
  });

  it('availability and view pick the same one-year perf (own perf without 一年 falls back to the sibling)', () => {
    const young = { ...data, perf: { DMA118: { asOf: '2026/12/09', withDist: { 六個月: 2 }, withoutDist: { 六個月: 1 } }, DMA119: perf.DMA119 } };
    expect(cardAvailability(young, 'DMA118').perf).toBe(true);
    expect(cardView(young, 'DMA118', { dist: true, perf: true })!.perf?.withDist).toBe('+5.00%');
    const half = { ...data, perf: { DMA118: { withDist: { 一年: 3 }, withoutDist: {} } } };
    expect(cardAvailability(half, 'DMA118').perf).toBe(false);
    expect(cardView(half, 'DMA118', { dist: true, perf: true })!.perf).toBeUndefined();
  });

  it('shrinks long account names so the card keeps its footer', async () => {
    expect(nameSize('中信-豐收富利3 AB雙核心')).toBe(84);
    expect(nameSize('一'.repeat(25))).toBe(68);
    expect(nameSize('一'.repeat(40))).toBe(56);
    const v = { ...cardView(data, 'DMA118', { dist: true, perf: true })!, name: '一二三四五六七八九十'.repeat(4) };
    const png = await renderCard(v);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1080, 1350]);
  }, 20_000);

  it('cache key changes with switches and data dates, not otherwise', () => {
    const k = (d: ApiData, o = { dist: true, perf: true }) => cardKey(cardView(d, 'DMA118', o)!);
    expect(k(data)).toBe(k(data));
    expect(k(data)).not.toBe(k(data, { dist: false, perf: true }));
    expect(k(data)).not.toBe(k({ ...data, navs: { ...navs, DMA118: { date: '2026/12/11', nav: '9.31' } } }));
    expect(k(data)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('renders a 1080×1350 PNG with the bundled Chinese font', async () => {
    const png = await renderCard(cardView(data, 'DMA118', { dist: true, perf: true })!);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1080, 1350]);
    expect(png.length).toBeLessThan(1024 * 1024); // LINE 預覽圖上限 1MB
  }, 20_000);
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
    expect(b.available).toEqual({ dist: true, perf: true });
    await get(d, '/api/me/cards/DMA118');
    expect(s.render).toHaveBeenCalledTimes(1);
    const off = JSON.parse((await get(d, '/api/me/cards/DMA118', 'dist=0')).body);
    expect(off.url).not.toBe(b.url);
    expect(s.render).toHaveBeenCalledTimes(2);
  });

  it('answers 503 without a bucket and 404 for unknown funds', async () => {
    expect((await get(deps(), '/api/me/cards/DMA118')).status).toBe(503);
    expect((await get(deps(store()), '/api/me/cards/DMA999')).status).toBe(404);
  });
});
