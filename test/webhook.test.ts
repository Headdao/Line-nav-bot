import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PRODUCTS } from '../src/config.js';
import { buildCatalog, catalogFromJSON, catalogToJSON } from '../src/core/report.js';
import type { NavPoint } from '../src/core/types.js';
import { parseProductPage } from '../src/scraper/parse.js';
import { handlePostback, handleText, welcome, type BotData, type UserStore } from '../src/webhook/commands.js';
import { verifySignature } from '../src/webhook/signature.js';

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const pages = ['UA0054', 'UA0093', 'UA0078'].map((c) => parseProductPage(c, fx(`${c.toLowerCase()}.html`)));
// 經過 JSON 來回，模擬從 Firestore 讀出
const catalog = catalogFromJSON(JSON.parse(JSON.stringify(catalogToJSON(buildCatalog(PRODUCTS, pages)))));
const navs: Record<string, NavPoint> = Object.fromEntries(
  [...catalog.funds.keys()].map((c) => [c, { date: '2026/12/10', nav: '9.31' }]),
);
const data: BotData = { catalog, navs };

function memUsers(): UserStore & { db: Record<string, string[]> } {
  const db: Record<string, string[]> = {};
  return { db, getCodes: async (u) => db[u] ?? [], setCodes: async (u, c) => void (db[u] = c) };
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
    expect(users.db.U1).toEqual(['DMA118', 'DMA119']);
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
    expect(users.db.U1).toEqual([]);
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

describe('signature', () => {
  it('accepts valid and rejects invalid signatures', () => {
    const body = '{"events":[]}';
    const sig = createHmac('sha256', 's3cret').update(body).digest('base64');
    expect(verifySignature(body, sig, 's3cret')).toBe(true);
    expect(verifySignature(body, sig, 'other')).toBe(false);
    expect(verifySignature(body, undefined, 's3cret')).toBe(false);
  });
});
