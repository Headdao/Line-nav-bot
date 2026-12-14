import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PRODUCTS } from '../src/config.js';
import { buildCatalog, catalogFromJSON, catalogToJSON, type Subscription } from '../src/core/report.js';
import type { NavPoint } from '../src/core/types.js';
import { parseProductPage } from '../src/scraper/parse.js';
import { handlePostback, handleText, welcome, type BotData, type UserStore } from '../src/webhook/commands.js';
import { verifySignature } from '../src/webhook/signature.js';

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const pages = ['UA0054', 'UA0093', 'UA0078', 'UA0053', 'UA0081', 'UA0080'].map((c) => parseProductPage(c, fx(`${c.toLowerCase()}.html`)));
// 經過 JSON 來回，模擬從 Firestore 讀出
const catalog = catalogFromJSON(JSON.parse(JSON.stringify(catalogToJSON(buildCatalog(PRODUCTS, pages)))));
const navs: Record<string, NavPoint> = Object.fromEntries(
  [...catalog.funds.keys()].map((c) => [c, { date: '2026/12/10', nav: '9.31' }]),
);
const data: BotData = { catalog, navs };

function memUsers(): UserStore & { db: Record<string, Subscription> } {
  const db: Record<string, Subscription> = {};
  return { db, getSubs: async (u) => db[u] ?? { codes: [], series: [] }, setSubs: async (u, sub) => void (db[u] = sub) };
}

describe('webhook commands', () => {
  it('shows featured report with a hint to unsubscribed users', async () => {
    const out = await handleText('淨值', 'U1', data, memUsers());
    expect(out[0].text).toContain('《豐收富利》');
    expect(out.at(-1)!.text).toContain('訂閱');
  });

  it('subscribes by code with siblings and reports only those', async () => {
    const users = memUsers();
    const r = await handleText('訂閱 dma118', 'U1', data, users);
    expect(r[0].text).toContain('中信-豐收富利3 AB雙核心(DMA118/119)');
    expect(users.db.U1.codes).toEqual(['DMA118', 'DMA119']);
    const out = await handleText('淨值', 'U1', data, users);
    expect(out).toHaveLength(1);
    expect(out[0].text).toContain('(DMA118/119)：9.31');
    expect(out[0].text).not.toContain('Shiller');
  });

  it('searches by keyword and offers add buttons', async () => {
    const r = await handleText('訂閱 Shiller', 'U1', data, memUsers());
    expect(r[0].text).toContain('找到 1 檔');
    expect(r[0].quickReply!.items[0].action.data).toBe('sub:DMA128');
  });

  it('asks to narrow down a broad search', async () => {
    const r = await handleText('訂閱 法國巴黎', 'U1', data, memUsers());
    expect(r[0].text).toContain('請再縮小關鍵字');
  });

  it('lists and removes via postback', async () => {
    const users = memUsers();
    await handlePostback('sub:DMA128', 'U1', data, users);
    const list = await handleText('我的標的', 'U1', data, users);
    expect(list[0].quickReply!.items[0].action.data).toBe('unsub:DMA128');
    await handlePostback('unsub:DMA128', 'U1', data, users);
    expect(users.db.U1.codes).toEqual([]);
  });

  it('answers a direct code query and link request', async () => {
    const q = await handleText('DMA129', 'U1', data, memUsers());
    expect(q[0].text).toContain('中信-Shiller全球多元(DMA128/129)');
    const l = await handleText('連結 DMA129', 'U1', data, memUsers());
    expect(l[0].text).toContain('cardif.moneydj.com');
  });

  it('greets new friends and handles unknown input', async () => {
    expect(welcome(data)[0].text).toContain('歡迎');
    expect((await handleText('你好', 'U1', data, memUsers()))[0].text).toContain('指令說明');
  });
});

describe('complete series', () => {
  it('keeps primary series for overlapping funds', () => {
    expect(catalog.funds.get('DMA115')!.seriesName).toBe('豐收富利');
    expect(catalog.funds.get('DMA190')!.seriesName).toBe('好利成彰');
    expect(catalog.series.find((s) => s.name === '好利成彰')!.codes).toContain('DMA115');
  });

  it('subscribes a whole series and lists overlaps inside it', async () => {
    const users = memUsers();
    expect((await handleText('訂閱 好利成彰', 'U1', data, users))[0].text).toContain('已訂閱整個《好利成彰》');
    await handleText('訂閱 DMA118', 'U1', data, users);
    await handleText('訂閱 DMA083', 'U1', data, users); // 屬於 4 個系列，每個系列各列一次
    const [t] = (await handleText('淨值', 'U1', data, users)).map((m) => m.text);
    expect(t).toContain('《好利成彰》');
    expect(t.match(/DMA083/g)).toHaveLength(4);
    expect(t.indexOf('DMA114/115')).toBeGreaterThan(t.indexOf('《好利成彰》'));
    expect(t.indexOf('DMA118/119')).toBeLessThan(t.indexOf('《好利成彰》'));
    const list = await handleText('我的標的', 'U1', data, users);
    expect(list[0].text).toContain('《好利成彰》整個系列');
    await handlePostback('unseries:好利成彰', 'U1', data, users);
    expect(users.db.U1.series).toEqual([]);
  });

  it('tags funds that belong to several series', async () => {
    expect(catalog.funds.get('DMA094')!.allSeries).toEqual(['好利成彰', '金色榮耀']);
    const r = await handleText('訂閱 ESG永續', 'U1', data, memUsers());
    expect(r[0].text).toContain('(DMA094/095)《好利成彰》《金色榮耀》');
  });

  it('lists a shared fund inside every subscribed series', async () => {
    const users = memUsers();
    await handleText('訂閱 好利成彰', 'U1', data, users);
    await handleText('訂閱 金色榮耀', 'U1', data, users);
    const [t] = (await handleText('淨值', 'U1', data, users)).map((m) => m.text);
    expect(t.match(/DMA094\/095/g)).toHaveLength(2);
    expect(t.indexOf('《金色榮耀》')).toBeGreaterThan(t.indexOf('《好利成彰》'));
  });

  it('shows a single subscription in every complete series it belongs to', async () => {
    const users = memUsers();
    await handleText('訂閱 DMA094', 'U1', data, users);
    await handleText('訂閱 DMA118', 'U1', data, users);
    const [t] = (await handleText('淨值', 'U1', data, users)).map((m) => m.text);
    expect(t.match(/DMA094\/095/g)).toHaveLength(2);
    expect(t).toContain('《好利成彰》');
    expect(t).toContain('《金色榮耀》');
    expect(t.match(/DMA118\/119/g)).toHaveLength(1);
  });

  it('keeps the featured report in the sample format', async () => {
    const [t] = (await handleText('淨值', 'U9', data, memUsers())).map((m) => m.text);
    expect(t).not.toContain('《好利成彰》');
    expect(t.match(/DMA114\/115/g)).toHaveLength(1);
  });

  it('reads the legacy catalog format', () => {
    const legacy = catalogFromJSON(Object.fromEntries(buildCatalog([{ code: 'UA0093' }], [pages[1]]).funds));
    expect(legacy.funds.has('DMA128')).toBe(true);
  });
});

describe('delisted subscriptions', () => {
  it('removes delisted codes and series and tells the user', async () => {
    const users = memUsers();
    users.db.U1 = { codes: ['DMA118', 'DMA119', 'DMA001'], series: ['好利成彰', '舊系列'] };
    const out = await handleText('淨值', 'U1', data, users);
    expect(out[0].text).toContain('《舊系列》、DMA001 已從官網下架');
    expect(out[1].text).toContain('DMA118/119');
    expect(users.db.U1).toEqual({ codes: ['DMA118', 'DMA119'], series: ['好利成彰'] });
  });

  it('shows the featured report when everything was delisted', async () => {
    const users = memUsers();
    users.db.U1 = { codes: ['DMA001'], series: [] };
    const out = await handleText('淨值', 'U1', data, users);
    expect(out[0].text).toContain('已從官網下架');
    expect(out[1].text).toContain('《豐收富利》');
  });
});

describe('signature', () => {
  it('accepts valid and rejects invalid signatures', () => {
    const body = '{"events":[]}';
    const sig = createHmac('sha256', 's3cret').update(body).digest('base64');
    expect(verifySignature(body, sig, 's3cret')).toBe(true);
    expect(verifySignature(body, sig, 'other')).toBe(false);
    expect(verifySignature(body, undefined, 's3cret')).toBe(false);
  });
});
