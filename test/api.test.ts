import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import { handleApi, MAX_BODY, navChange, PRIVATE_CACHE, PUBLIC_CACHE, type ApiData, type ApiDeps } from '../src/api/api.js';
import { readBody } from '../src/api/body.js';
import { makeShortId, SHORT_ID_ALPHABET, userPatch } from '../src/api/users.js';
import { formatStats } from '../src/core/stats.js';
import { idTokenVerifier } from '../src/api/auth.js';
import { PRODUCTS } from '../src/config.js';
import { DEFAULT_APP_CONFIG, resolveAppConfig } from '../src/core/app-config.js';
import { buildCatalog, catalogFromJSON, catalogToJSON, siblings, type Subscription } from '../src/core/report.js';
import type { NavPoint } from '../src/core/types.js';
import { parseProductPage } from '../src/scraper/parse.js';
import { handleText, productNames } from '../src/webhook/commands.js';
import { memoryAlertStore } from '../src/webhook/alert-store.js';

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const pages = ['UA0054', 'UA0093', 'UA0078', 'UA0053', 'UA0081', 'UA0080', 'UA0072'].map((c) => parseProductPage(c, fx(`${c.toLowerCase()}.html`)));
const catalog = catalogFromJSON(JSON.parse(JSON.stringify(catalogToJSON(buildCatalog(PRODUCTS, pages)))));
const navs: Record<string, NavPoint> = Object.fromEntries([...catalog.funds.keys()].map((c) => [c, { date: '2026/12/10', nav: '9.31' }]));
const data: ApiData = { catalog, navs, perf: { DMA118: { asOf: '2026/12/09', withDist: { 一年: 5.1 } } } };

function deps(over: Partial<ApiDeps> = {}) {
  const db: Record<string, Subscription> = {};
  const ensured: string[] = [];
  const opened: string[] = [];
  const pagesViewed: [string, string][] = [];
  const sharesSent: string[] = [];
  const mem = memoryAlertStore();
  const d: ApiDeps = {
    loadData: async () => data,
    getConfig: async () => DEFAULT_APP_CONFIG,
    getHistory: async (code) => (code === 'DMA118' ? { dates: ['2026/12/09', '2026/12/10'], navs: [9.2, 9.31] } : undefined),
    users: { getSubs: async (u) => db[u] ?? { codes: [], series: [] }, setSubs: async (u, s) => void (db[u] = s) },
    ensureUser: async (u) => void ensured.push(u.userId),
    verify: async (t) => (t === 'good' ? { userId: 'U1', name: '比爾', exp: 9e9 } : undefined),
    recordOpen: async (u) => void opened.push(u),
    recordPage: async (u, p) => void pagesViewed.push([u, p]),
    recordShareSent: async (u) => void sharesSent.push(u),
    alerts: mem.store,
    ...over,
  };
  return { d, db, ensured, opened, pagesViewed, sharesSent, mem };
}
const call = (d: ApiDeps, method: string, path: string, body?: unknown, token?: string) =>
  handleApi({ method, path, body: body === undefined ? undefined : JSON.stringify(body), authorization: token ? `Bearer ${token}` : undefined }, d);

describe('app config', () => {
  it('falls back to defaults and never uses forbidden wording', () => {
    const c = resolveAppConfig({ disclaimers: { report: '  自訂頁尾 ', page: '' }, perfPeriods: ['一年', 3] });
    expect(c.disclaimers.report).toBe('自訂頁尾');
    expect(c.disclaimers.page).toBe(DEFAULT_APP_CONFIG.disclaimers.page);
    expect(c.disclaimers.share).toContain('撥回金額非固定。資產撥回比率並不代表報酬率。投資帳戶具有');
    expect(c.disclaimers.page).not.toContain('並不代表報酬率');
    expect(c.perfPeriods).toEqual(['一年']);
    expect(resolveAppConfig(undefined)).toEqual(DEFAULT_APP_CONFIG);
    expect(JSON.stringify(DEFAULT_APP_CONFIG)).not.toMatch(/個人整理|非官方/);
  });

  it('uses the configured footer in text replies', async () => {
    const out = await handleText('DMA118', 'U1', { ...data, footer: '資料來源：測試頁尾' }, deps().d.users);
    expect(out[0].text).toContain('資料來源：測試頁尾');
  });
});

describe('public API', () => {
  it('serves config and the fund list with a public cache', async () => {
    const { d } = deps();
    const c = await call(d, 'GET', '/api/config');
    expect(c.headers['Cache-Control']).toBe(PUBLIC_CACHE);
    expect(JSON.parse(c.body).disclaimers.share).toBe(DEFAULT_APP_CONFIG.disclaimers.share);
    const r = await call(d, 'GET', '/api/funds');
    const body = JSON.parse(r.body);
    expect(body.funds.length).toBe(catalog.funds.size);
    expect(body.funds.find((f: any) => f.code === 'DMA118')).toMatchObject({ group: ['DMA118', 'DMA119'], nav: '9.31', name: '中信-豐收富利3 AB雙核心' });
    expect(body.series.some((s: any) => s.name === '好利成彰' && s.complete)).toBe(true);
  });

  it('serves one fund with history (newest first), change and perf', async () => {
    const r = await call(deps().d, 'GET', '/api/funds/dma118');
    expect(r.status).toBe(200);
    const b = JSON.parse(r.body);
    expect(b.history).toEqual([
      { date: '2026/12/10', nav: 9.31 },
      { date: '2026/12/09', nav: 9.2 },
    ]);
    expect(b.change).toMatchObject({ prev: 9.2, diff: 0.11 });
    expect(b.perf).toMatchObject({ withDist: { 一年: 5.1 } });
    expect(b.variants.map((v: any) => v.code)).toEqual(['DMA118', 'DMA119']);
    expect(b.variants.every((v: any) => typeof v.variant === 'string')).toBe(true);
    expect(b.perfs).toMatchObject({ DMA118: { withDist: { 一年: 5.1 } }, DMA119: null });
    expect(b.products[0]).toBe(b.primarySeries);
    expect(b.navUrl).toContain('DMA118');
    const short = await handleApi({ method: 'GET', path: '/api/funds/DMA118' }, deps({ loadData: async () => ({ ...data, linkBase: 'https://n.example.com/' }) }).d);
    expect(JSON.parse(short.body).navUrl).toBe('https://n.example.com/DMA118');
    expect((await call(deps().d, 'GET', '/api/funds/DMA999')).status).toBe(404);
    expect(navChange({ dates: ['2026/12/10'], navs: [1] }, '2026/12/10')).toBeNull();
    // 紀錄最後一筆跟目前淨值日期對不上（某天沒寫進去）：不顯示漲跌
    expect(navChange({ dates: ['2026/12/08', '2026/12/09'], navs: [1, 2] }, '2026/12/10')).toBeNull();
  });

  it('serves the full NAV series and distributions as trend, and only the last 90 days as history', async () => {
    const dates = Array.from({ length: 200 }, (_, i) => `2026/${String(Math.floor(i / 28) + 1).padStart(2, '0')}/${String((i % 28) + 1).padStart(2, '0')}`);
    const long = { dates, navs: dates.map((_, i) => 10 + i / 100) };
    const d118 = { baseDates: ['2026/03/16'], amounts: [0.05], navs: [10.2] };
    const empty = { baseDates: [], amounts: [], navs: [] };
    const getDists = vi.fn(async (c: string) => (c === 'DMA118' ? d118 : c === 'DMA119' ? empty : undefined));
    const b = JSON.parse((await call(deps({ getHistory: async () => long, getDists }).d, 'GET', '/api/funds/DMA118')).body);
    expect(b.history).toHaveLength(90);
    expect(b.history[0]).toEqual({ date: dates[199], nav: long.navs[199] });
    expect(b.history[89]).toEqual({ date: dates[110], nav: long.navs[110] });
    expect(b.trend.dates).toEqual(dates);
    expect(b.trend.navs).toEqual(long.navs);
    expect(b.trend.dists).toEqual([{ baseDate: '2026/03/16', payDate: null, amount: 0.05 }]);
    // 轉投入自己沒有撥回紀錄：借同組、淨值相同的月撥現
    const b119 = JSON.parse((await call(deps({ getHistory: async () => long, getDists }).d, 'GET', '/api/funds/DMA119')).body);
    expect(b119.trend.dists).toEqual([{ baseDate: '2026/03/16', payDate: null, amount: 0.05 }]);
    // 淨值不同（累積類）不借
    const diff = { ...data, navs: { ...navs, DMA119: { date: '2026/12/10', nav: '12.00' } } };
    const b2 = JSON.parse((await call(deps({ loadData: async () => diff, getHistory: async () => long, getDists }).d, 'GET', '/api/funds/DMA119')).body);
    expect(b2.trend.dists).toEqual([]);
    // 沒有 getDists 或沒有紀錄：空的
    expect(JSON.parse((await call(deps().d, 'GET', '/api/funds/DMA999')).body).trend).toBeUndefined();
    expect(JSON.parse((await call(deps().d, 'GET', '/api/funds/DMA118')).body).trend).toEqual({ dates: ['2026/12/09', '2026/12/10'], navs: [9.2, 9.31], dists: [] });
  });

  it('adds RR, the base-date rule with its next date, and the profile without internal fields', async () => {
    const profile = { fields: { 投資類型: '組合型' }, basic: { 成立日期: '2020/01/02' }, rr: 'RR3', pdfHash: 'abc', sourceUrl: 'https://life.cardif.com.tw/x.pdf', checkedAt: '2026-12-16' };
    const d = deps({
      loadData: async () => ({ ...data, today: '2026-12-16', profileIndex: { DMA118: { rule: '每月第一個資產評價日', kind: { kind: 'nthTradingDayOfMonth', n: 1 }, rr: 'RR3' } } }),
      getProfile: async (c) => (c === 'DMA118' ? profile : undefined),
    }).d;
    const b = JSON.parse((await call(d, 'GET', '/api/funds/DMA118')).body);
    expect(b.rr).toBe('RR3');
    expect(b.baseDate).toEqual({ code: 'DMA118', rule: '每月第一個資產評價日', next: '2027/01/04' });
    expect(b.profile).toEqual({ fields: { 投資類型: '組合型' }, notes: {}, basic: { 成立日期: '2020/01/02' }, distRule: null, sourceUrl: 'https://life.cardif.com.tw/x.pdf', checkedAt: '2026-12-16' });
    // 還沒有資料、或讀 profile 失敗：照常回應
    const none = JSON.parse((await call(deps({ getProfile: async () => Promise.reject(new Error('x')) }).d, 'GET', '/api/funds/DMA118')).body);
    expect(none).toMatchObject({ rr: null, baseDate: null, profile: null });
  });
});

describe('personal API', () => {
  it('needs a verified ID token and is never cached', async () => {
    const { d } = deps();
    for (const [m, p] of [['GET', '/api/me'], ['PUT', '/api/me/subs'], ['POST', '/api/me/opened']] as const) {
      const r = await call(d, m, p, undefined, 'bad');
      expect(r.status).toBe(401);
      expect(r.headers['Cache-Control']).toBe(PRIVATE_CACHE);
    }
  });

  it('creates the user on first /api/me and returns subscriptions', async () => {
    const { d, ensured } = deps();
    const r = await call(d, 'GET', '/api/me', undefined, 'good');
    expect(JSON.parse(r.body)).toEqual({ codes: [], series: [], placement: {}, excluded: {}, groups: [], alerts: [], hits: [] });
    expect(r.headers['Cache-Control']).toBe(PRIVATE_CACHE);
    expect(ensured).toEqual(['U1']);
  });

  it('replaces subscriptions as a whole, normalized like text commands', async () => {
    const { d, db } = deps();
    // 上架多個商品、而且是組內第一個代號的標的
    const multi = [...catalog.funds.keys()].find((c) => siblings(catalog, c)[0] === c && productNames(data, c).length > 1)!;
    const other = productNames(data, multi)[1];
    const r = await call(d, 'PUT', '/api/me/subs', { codes: ['dma118', 'DMA999', multi], series: ['好利成彰', '不存在'], placement: { [multi]: other, DMA118: '不存在' } }, 'good');
    expect(r.status).toBe(200);
    expect(db.U1.codes).toContain('DMA119');
    expect(db.U1.codes).not.toContain('DMA999');
    expect(db.U1.series).toEqual(['好利成彰']);
    expect(db.U1.placement).toEqual({ [multi]: other });
    // 分組跟「淨值」速報同一套：整個商品的組 whole；每一列都可移除（整個商品的列移除時記進 excluded）
    const groups = JSON.parse(r.body).groups;
    const whole = groups.find((g: any) => g.name === '好利成彰');
    expect(whole.whole).toBe(true);
    const row118 = groups.flatMap((g: any) => g.rows).find((x: any) => x.codes.includes('DMA118'));
    expect(row118).toMatchObject({ codes: ['DMA118', 'DMA119'], removable: true, nav: '9.31' });
    expect(whole.rows.every((x: any) => x.removable)).toBe(true);
    // 文字指令看到同一份
    const mine = await handleText('我的標的', 'U1', data, d.users);
    expect(mine[0].text).toContain('DMA118/119');
  });

  it('removes one fund from a whole-product subscription and lists it under the product to add back', async () => {
    const { d, db } = deps();
    const s = catalog.series.find((x) => x.name === '好利成彰')!;
    const one = s.codes[0];
    const group = siblings(catalog, one);
    // 只給一個代號、小寫：同組補齊；沒訂閱的商品、不在商品裡的代號都丟掉
    const r = await call(d, 'PUT', '/api/me/subs', { codes: [], series: ['好利成彰'], excluded: { 好利成彰: [one.toLowerCase(), 'DMA999'], 豐收富利: ['DMA118'] } }, 'good');
    expect(r.status).toBe(200);
    expect(db.U1.excluded).toEqual({ 好利成彰: group });
    const body = JSON.parse(r.body);
    expect(body.excluded).toEqual({ 好利成彰: group });
    const g = body.groups.find((x: any) => x.name === '好利成彰');
    expect(g.rows.some((x: any) => x.codes.includes(one))).toBe(false);
    expect(g.rows.length).toBeGreaterThan(0);
    expect(g.excluded).toEqual([{ codes: group, name: expect.any(String) }]);
    // 文字指令「我的標的」也看得到
    const mine = await handleText('我的標的', 'U1', data, d.users);
    expect(mine[0].text).toMatch(/《好利成彰》整個商品（已移除：.+）/);
    // 全部移除：組還在，可加回或取消整個商品
    const all = await call(d, 'PUT', '/api/me/subs', { codes: [], series: ['好利成彰'], excluded: { 好利成彰: s.codes } }, 'good');
    const g2 = JSON.parse(all.body).groups.find((x: any) => x.name === '好利成彰');
    expect(g2.rows).toEqual([]);
    expect(g2.whole).toBe(true);
    expect((await call(d, 'PUT', '/api/me/subs', { codes: [], series: [], excluded: { a: 'x' } }, 'good')).status).toBe(400);
  });

  it('rejects malformed bodies and records LIFF opens and page views', async () => {
    const { d, opened, pagesViewed, sharesSent } = deps();
    expect((await call(d, 'PUT', '/api/me/subs', { codes: 'DMA118', series: [] }, 'good')).status).toBe(400);
    // 以 bytes 計：2.2 萬個中文字約 66KB
    expect((await handleApi({ method: 'PUT', path: '/api/me/subs', body: '中'.repeat(22_000), authorization: 'Bearer good' }, d)).status).toBe(413);
    expect(await readBody(Readable.from([Buffer.alloc(MAX_BODY), Buffer.from('x')]), MAX_BODY)).toBeUndefined();
    expect(await readBody(Readable.from([Buffer.from('{"a":'), Buffer.from('1}')]), MAX_BODY)).toBe('{"a":1}');
    expect((await call(d, 'POST', '/api/me/opened', undefined, 'good')).status).toBe(204);
    expect(opened).toEqual(['U1']);
    expect((await call(d, 'POST', '/api/me/page', { page: 'focus' })).status).toBe(401);
    expect((await call(d, 'POST', '/api/me/page', {}, 'good')).status).toBe(400);
    expect((await call(d, 'POST', '/api/me/page', { page: 'rank' }, 'good')).status).toBe(400);
    expect((await call(d, 'POST', '/api/me/page', { page: 'focus' }, 'good')).status).toBe(204);
    expect(pagesViewed).toEqual([['U1', 'focus']]);
    expect((await call(d, 'POST', '/api/me/share-sent')).status).toBe(401);
    expect(sharesSent).toEqual([]);
    expect((await call(d, 'POST', '/api/me/share-sent', undefined, 'good')).status).toBe(204);
    expect(sharesSent).toEqual(['U1']);
    expect((await call(d, 'GET', '/api/nope')).status).toBe(404);
  });
});

describe('price alerts API', () => {
  it('saves thresholds on the group head, returns them in /api/me, and validates input', async () => {
    const { d, mem } = deps();
    const put = (code: string, body: unknown) => call(d, 'PUT', `/api/me/alerts/${code}`, body, 'good');
    const r = await put('DMA119', { above: 10, below: 9.5 });
    expect(r.status).toBe(200);
    expect(r.headers['Cache-Control']).toBe(PRIVATE_CACHE);
    expect(JSON.parse(r.body).alerts).toEqual([
      { code: 'DMA118', type: 'navAbove', threshold: 10, armed: true },
      { code: 'DMA118', type: 'navBelow', threshold: 9.5, armed: true },
    ]);
    expect(mem.alerts.U1.map((a) => a.id)).toEqual(['DMA118:navAbove', 'DMA118:navBelow']);
    const me = JSON.parse((await call(d, 'GET', '/api/me', undefined, 'good')).body);
    expect(me.alerts).toHaveLength(2);
    // 只清掉高於
    expect(JSON.parse((await put('DMA118', { above: null, below: 9.5 })).body).alerts).toHaveLength(1);

    expect((await put('DMA118', { above: 9, below: 9.5 })).status).toBe(400);
    expect((await put('DMA118', { above: -1 })).status).toBe(400);
    expect((await put('DMA118', { below: '9.5' })).status).toBe(400);
    expect((await put('DMA999', { below: 9 })).status).toBe(404);
    expect((await call(d, 'PUT', '/api/me/alerts/DMA118', { below: 9 })).status).toBe(401);
  });

  it('re-checks the cap on each transaction retry', async () => {
    const { d, mem } = deps();
    const full = [...catalog.funds.keys()].filter((c) => siblings(catalog, c)[0] === c).slice(0, 10);
    let tries = 0;
    // 模擬 transaction 衝突重跑：第一次讀到滿 20 條，重跑時另一邊已經刪掉一條
    mem.store.update = async (_u, fn) => {
      const twenty = full.flatMap((c) => [
        { id: `${c}:navAbove`, type: 'navAbove' as const, code: c, threshold: 11, armed: true },
        { id: `${c}:navBelow`, type: 'navBelow' as const, code: c, threshold: 9, armed: true },
      ]);
      tries++;
      fn(twenty);
      return fn(twenty.slice(1));
    };
    const extra = [...catalog.funds.keys()].filter((c) => siblings(catalog, c)[0] === c)[10];
    const r = await call(d, 'PUT', `/api/me/alerts/${extra}`, { below: 9 }, 'good');
    expect(tries).toBe(1);
    expect(r.status).toBe(200);
  });

  it('caps alerts at 20 per person', async () => {
    const { d } = deps();
    const codes = [...catalog.funds.keys()].filter((c) => siblings(catalog, c)[0] === c).slice(0, 11);
    for (const c of codes.slice(0, 10)) expect((await call(d, 'PUT', `/api/me/alerts/${c}`, { above: 11, below: 9 }, 'good')).status).toBe(200);
    const over = await call(d, 'PUT', `/api/me/alerts/${codes[10]}`, { below: 9 }, 'good');
    expect(over.status).toBe(400);
    expect(JSON.parse(over.body).error).toContain('最多 20 條');
    // 改既有的門檻、刪除都還可以
    expect((await call(d, 'PUT', `/api/me/alerts/${codes[0]}`, { above: 12, below: 9 }, 'good')).status).toBe(200);
    expect((await call(d, 'PUT', `/api/me/alerts/${codes[0]}`, { above: null, below: null }, 'good')).status).toBe(200);
  });

  it('lists unread hits as sentences and clears only the ids shown', async () => {
    const { d, mem } = deps();
    const hit = (id: string, navDate: string) => ({ id, alertId: 'DMA118:navBelow', type: 'navBelow' as const, code: 'DMA118', threshold: 9.5, nav: 9.31, navDate });
    mem.hits.U1 = [hit('a', '2026/12/10'), hit('b', '2026/12/11')];
    const me = JSON.parse((await call(d, 'GET', '/api/me', undefined, 'good')).body);
    expect(me.hits[0]).toEqual({ id: 'a', code: 'DMA118', type: 'navBelow', navDate: '2026/12/10', text: expect.stringMatching(/^中信-豐收富利3 AB雙核心\(DMA118\/119\) 2026\/12\/10 淨值 9\.31，低於你設的 9\.5。$/) });
    // 讀取本身不清除
    expect(mem.hits.U1).toHaveLength(2);
    expect((await call(d, 'POST', '/api/me/alert-hits/clear', { ids: ['a'] }, 'good')).status).toBe(204);
    expect(mem.hits.U1.map((h) => h.id)).toEqual(['b']);
    expect((await call(d, 'POST', '/api/me/alert-hits/clear', { ids: 'a' }, 'good')).status).toBe(400);
  });
});

describe('ID token verifier', () => {
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  it('verifies with the Login Channel ID, caches until exp, rejects other audiences', async () => {
    let now = 1_000_000_000_000;
    const fetchFn = vi.fn(async (_u: any, init: any) => {
      const p = new URLSearchParams(init.body);
      if (p.get('id_token') === 'other-aud') return ok({ sub: 'U2', aud: 'X', exp: now / 1000 + 60 });
      return ok({ sub: 'U1', aud: '200', name: '比爾', exp: now / 1000 + 60 });
    });
    const verify = idTokenVerifier('200', fetchFn as unknown as typeof fetch, () => now);
    expect(await verify('t1')).toMatchObject({ userId: 'U1', name: '比爾' });
    expect(new URLSearchParams(fetchFn.mock.calls[0][1].body).get('client_id')).toBe('200');
    await verify('t1');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now += 61_000; // 快取過期後重新向 LINE 驗證
    expect(await verify('t1')).toMatchObject({ userId: 'U1' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(await verify('other-aud')).toBeUndefined();
    expect(await idTokenVerifier(undefined, fetchFn as unknown as typeof fetch)('t1')).toBeUndefined();
  });

  it('returns undefined when LINE rejects the token', async () => {
    const verify = idTokenVerifier('200', (async () => new Response('{}', { status: 400 })) as unknown as typeof fetch);
    expect(await verify('bad')).toBeUndefined();
  });
});

describe('users', () => {
  it('makes 6-character short IDs without look-alike characters', () => {
    const id = makeShortId();
    expect(id).toMatch(new RegExp(`^[${SHORT_ID_ALPHABET}]{6}$`));
    expect(SHORT_ID_ALPHABET).not.toMatch(/[01OIL]/);
  });

  it('fills missing fields only, never overwriting shortId or displayName', () => {
    const u = { userId: 'U1', name: '比爾', exp: 0 };
    expect(userPatch({ exists: false }, u, 'T')).toEqual({ fields: { displayName: '比爾', createdAt: 'T' }, needsShortId: true });
    // v1 的舊好友，token 沒有名字：仍要補 shortId
    expect(userPatch({ exists: true }, { userId: 'U1', exp: 0 }, 'T')).toEqual({ fields: {}, needsShortId: true });
    // 已有 shortId、沒有 displayName：只補名字，不動 shortId
    expect(userPatch({ exists: true, shortId: 'ABC234' }, u, 'T')).toEqual({ fields: { displayName: '比爾' }, needsShortId: false });
    expect(userPatch({ exists: true, shortId: 'ABC234', displayName: '舊名' }, u, 'T')).toBeUndefined();
  });
});

describe('stats', () => {
  it('lists LIFF opens in the command summary', () => {
    const text = formatStats({
      days: 1,
      dates: ['2026-12-16'],
      docs: [{ counts: { liff: 3 }, users: { U1: { liff: 2 }, U2: { liff: 1 } } }],
      followers: 10,
      topSubs: [],
      names: {},
    });
    expect(text).toContain('LIFF 開啟：3 次／2 人');
  });
});
