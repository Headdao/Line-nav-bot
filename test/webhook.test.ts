import { UNIFIED_DISCLAIMER } from '../src/core/app-config.js';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PRODUCTS } from '../src/config.js';
import { buildCatalog, catalogFromJSON, catalogToJSON, type Subscription } from '../src/core/report.js';
import type { NavPoint } from '../src/core/types.js';
import { parseProductPage } from '../src/scraper/parse.js';
import { findByName, handlePostback, handleText, perfBlock, welcome, withAlertHits, type BotData, type UserStore } from '../src/webhook/commands.js';
import { verifySignature } from '../src/webhook/signature.js';
import { shortLinkCode } from '../src/webhook/short-link.js';

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const pages = ['UA0054', 'UA0093', 'UA0078', 'UA0053', 'UA0081', 'UA0080', 'UA0072'].map((c) => parseProductPage(c, fx(`${c.toLowerCase()}.html`)));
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

describe('performance in a direct code query', () => {
  const perf = {
    DMA118: { asOf: '2026/12/12', withDist: { 一個月: -1.2, 一年: 5.1, 成立以來: 12, 三年: 9 }, withoutDist: {}, dist: { amount: 0.042, baseDate: '2026/11/16', baseNav: 10.12, rate: 0.415, navBasis: 'baseDate', currency: '美元' } },
    DMA119: { asOf: '2026/12/12', withDist: { 一個月: -1.2, 一年: 5.1, 成立以來: 12 }, withoutDist: {} },
  };

  it('adds 含撥回 returns and the distribution rate before the links, with the disclaimer only once at the very bottom', async () => {
    const out = await handleText('DMA118', 'U1', { ...data, perf, footer: '警語測試' }, memUsers());
    const t = out.at(-1)!.text;
    expect(t).toContain('績效（含撥回，2026/12/12）\n一個月 -1.20%｜一年 +5.10%｜成立以來 +12.00%');
    expect(t).not.toContain('三年');
    expect(t).toContain('💰 當次撥回率 0.415%（DMA118，每單位 0.042 美元 ÷ 基準日淨值 10.12，基準日 2026/11/16）');
    expect(t.indexOf('績效')).toBeLessThan(t.indexOf('🔗 官網淨值'));
    // 比爾 12/17：上下警語重複，只留最下方
    expect(t.split('警語測試').length).toBe(2);
    expect(t.endsWith('\n\n警語測試')).toBe(true);
    expect(t).not.toContain('撥回機制來源可能為本金');
    expect(t).not.toMatch(/個人整理|非官方/);
  });

  it('lists each class when their returns differ, labels pay-date NAV, and uses configured periods', () => {
    const differ = { ...perf, DMA119: { ...perf.DMA119, withDist: { 一年: 4.9 } }, DMA118: { ...perf.DMA118, dist: { ...perf.DMA118.dist, navBasis: 'payDate' } } };
    const b = perfBlock({ ...data, perf: differ, perfPeriods: ['一年'] }, 'DMA118');
    expect(b).toContain('DMA118 月撥現：一年 +5.10%\nDMA119 轉投入：一年 +4.90%');
    expect(b).toContain('÷ 撥回日淨值 10.12');
  });

  it('drops the code prefix for a single-code fund, keeps it when only part of a pair has data', () => {
    const one = { DMA127: { asOf: '2026/12/12', withDist: { 一年: -0.004 }, withoutDist: {} } };
    const single = perfBlock({ ...data, perf: one, perfPeriods: ['一年'] }, 'DMA127');
    expect(single).toContain('）\n一年 0.00%');
    expect(single).not.toContain('-0.00%');
    const partial = perfBlock({ ...data, perf: { DMA118: perf.DMA118 }, perfPeriods: ['一年'] }, 'DMA118');
    expect(partial).toContain('DMA118 月撥現：一年 +5.10%');
  });

  it('adds nothing when there is no performance data yet', async () => {
    expect(perfBlock(data, 'DMA118')).toBe('');
    const t = (await handleText('DMA118', 'U1', data, memUsers())).at(-1)!.text;
    expect(t).not.toContain('📈');
    expect(t).not.toMatch(/一年 [+-]/);
  });
});

describe('price alerts in the 淨值 reply', () => {
  const hit = { id: 'h', alertId: 'DMA114:navBelow', type: 'navBelow' as const, code: 'DMA114', threshold: 9.5, nav: 9.48, navDate: '2026/12/10' };

  it('adds one alert message before the untouched report only when there are hits', async () => {
    const report = await handleText('淨值', 'U1', data, memUsers());
    expect(withAlertHits(report, [], data)).toBe(report);
    const out = withAlertHits(report, [hit], data);
    expect(out).toHaveLength(report.length + 1);
    expect(out.slice(1)).toEqual(report);
    expect(out[0].text).toContain('(DMA114/115) 2026/12/10 淨值 9.48，低於你設的 9.5。');
    expect(out[0].text).not.toMatch(/https?:/);
  });

  it('folds the alert into the first message when the report already uses all 5', () => {
    const five = Array.from({ length: 5 }, (_, i) => ({ type: 'text' as const, text: `part ${i}` }));
    const out = withAlertHits(five, [hit], data);
    expect(out).toHaveLength(5);
    expect(out[0].text).toMatch(/^🔔 到價提醒[\s\S]*\n\npart 0$/);
    expect(out.slice(1)).toEqual(five.slice(1));
  });

  it('shows a delisted fund by its code', () => {
    expect(withAlertHits([], [{ ...hit, code: 'DMA999' }], data)[0].text).toContain('DMA999 2026/12/10');
  });
});

describe('webhook commands', () => {
  it('uses the short link domain when set', async () => {
    const out = await handleText('DMA100', 'U1', { ...data, linkBase: 'https://n.example.com/' }, memUsers());
    expect(out.at(-1)!.text).toContain('DMA100：https://n.example.com/DMA100');
    const link = await handleText('連結 DMA118', 'U1', { ...data, linkBase: 'https://n.example.com' }, memUsers());
    expect(link[0].text).toContain('https://n.example.com/DMA118');
  });

  it('maps short link paths to codes', () => {
    expect(shortLinkCode('/DMA100')).toBe('DMA100');
    expect(shortLinkCode('/dma071/?x=1')).toBe('DMA071');
    expect(shortLinkCode('/')).toBeUndefined();
    expect(shortLinkCode('/DMA1000')).toBeUndefined();
  });

  it('adds each fund\'s own NAV page link to a direct code query', async () => {
    const out = await handleText('DMA118 dma128', 'U1', data, memUsers());
    expect(out).toHaveLength(1);
    expect(out[0].text).toContain('🔗 官網淨值');
    expect(out[0].text).toContain('DMA118：https://cardif.moneydj.com/main.asp?sUrl=$W$MCP$MCP02]DJHTM{A}DMA118');
    expect(out[0].text).toContain('DMA128：');
    expect(out[0].text).not.toContain('DMA119：');
    expect(out[0].text).not.toContain('reurl.cc');
  });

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
    expect(out[0].text).not.toContain('reurl.cc');
    expect(out[0].text).toContain(UNIFIED_DISCLAIMER);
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

describe('account short names', () => {
  const ask = async (msg: string, users = memUsers()) => handleText(msg, 'U1', data, users);

  it('answers a bare short name like a code query, with every class of that account', async () => {
    const t = (await ask('好勢承雙')).at(-1)!.text;
    expect(t).toContain('(DMA124)：9.31');
    expect(t).toContain('(DMA125)：9.31');
    expect(t).toContain('🔗 官網淨值');
    expect(t).not.toContain('看不懂');
  });

  it.each(['安聯好勢承雙', '安聯 好勢承雙', '安聯-新台幣好勢承雙', '新臺幣好勢承雙', '「好勢承雙」'])('accepts the spelling %s', async (q) => {
    expect(findByName(data, q).sort()).toEqual(['DMA124', 'DMA125']);
  });

  it('ignores width, case, spaces and hyphens', () => {
    expect(findByName(data, 'ｓｈｉｌｌｅｒ')).toEqual(['DMA128']);
    expect(findByName(data, '中信豐收富利3AB雙核心')).toEqual(['DMA118']);
    expect(findByName(data, '中國信託 主動增益')).toEqual(['DMA122']);
  });

  it('takes a full short name as that fund only', () => {
    expect(findByName(data, '摩根-豐收富利')).toEqual(['DMA068']);
  });

  it('offers buttons when several accounts match, and the button answers', async () => {
    const [r] = await ask('豐收富利');
    expect(r.text).toContain('找到 6 檔');
    const actions = r.quickReply!.items.map((i) => i.action);
    expect(actions.map((a) => a.data)).toContain('nav:DMA118');
    expect(actions.every((a) => a.label.length <= 20)).toBe(true);
    expect((await handlePostback('nav:DMA118', 'U1', data, memUsers()))[0].text).toContain('(DMA118/119)：9.31');
    expect((await handlePostback('nav:DMA999', 'U1', data, memUsers()))[0].text).toContain('找不到 DMA999');
  });

  it('does not treat chat or words from the official disclaimer as a name', async () => {
    for (const q of ['你好', '謝謝', '投資', '本金', '撥回', '月', '-', '']) expect(findByName(data, q)).toEqual([]);
    expect((await ask('撥回'))[0].text).toContain('指令說明');
  });

  it('tells same-named classes apart in the performance blocks, in the same order as the NAVs', async () => {
    const p = (v: number) => ({ asOf: '2026/12/24', withDist: { 一年: v }, withoutDist: {} });
    const perf = { DMA124: p(5.1), DMA125: p(5.2) };
    for (const q of ['好勢承雙', 'DMA125 DMA124']) {
      const t = (await handleText(q, 'U1', { ...data, perf }, memUsers())).at(-1)!.text;
      expect(t).toContain('📈 安聯-新臺幣好勢承雙(DMA124 月撥現) 績效（含撥回，2026/12/24）\n一年 +5.10%');
      expect(t).toContain('📈 安聯-新臺幣好勢承雙(DMA125 累積) 績效（含撥回，2026/12/24）\n一年 +5.20%');
    }
    const t = (await handleText('好勢承雙', 'U1', { ...data, perf }, memUsers())).at(-1)!.text;
    for (const [a, b] of [['(DMA124)：', '(DMA125)：'], ['DMA124 月撥現', 'DMA125 累積'], ['DMA124：http', 'DMA125：http']]) {
      expect(t.indexOf(a)).toBeGreaterThan(-1);
      expect(t.indexOf(a)).toBeLessThan(t.indexOf(b));
    }
    expect(findByName(data, '台灣金贊')).toEqual(['DMA083', 'DMA084', 'DMA127']);
    // 只有一檔時標題維持原樣
    expect((await handleText('DMA124', 'U1', { ...data, perf }, memUsers())).at(-1)!.text).toContain('📈 安聯-新臺幣好勢承雙 績效');
  });

  it('labels same-named funds with their code in 我的標的', async () => {
    const users = memUsers();
    await ask('訂閱 DMA124 DMA125', users);
    const labels = (await ask('我的標的', users))[0].quickReply!.items.map((i) => i.action.label);
    expect(labels.map((l) => l.slice(-7))).toEqual([' DMA124', ' DMA125']);
    expect(labels.every((l) => l.length <= 20)).toBe(true);
  });

  it('labels same-named funds with their code when subscribing', async () => {
    const [r] = await ask('訂閱 好勢承雙');
    const labels = r.quickReply!.items.map((i) => i.action.label);
    expect(new Set(labels).size).toBe(2);
    expect(labels.some((l) => l.endsWith('DMA124'))).toBe(true);
  });

  it('unsubscribes by name only what is subscribed, asking when several match', async () => {
    const users = memUsers();
    await ask('訂閱 DMA124 DMA118', users);
    expect((await ask('取消訂閱 好勢承雙', users))[0].text).toContain('已取消訂閱 DMA124。');
    expect(users.db.U1.codes).toEqual(['DMA118', 'DMA119']);
    expect((await ask('取消訂閱 好勢承雙', users))[0].text).toBe('你沒有訂閱這檔標的。');
    await ask('訂閱 DMA124 DMA125', users);
    const [r] = await ask('取消訂閱 好勢承雙', users);
    expect(r.quickReply!.items.map((i) => i.action.data).sort()).toEqual(['unsub:DMA124', 'unsub:DMA125']);
    expect(users.db.U1.codes).toContain('DMA124');
    expect((await ask('取消訂閱 沒這檔', users))[0].text).toContain('找不到');
  });

  it('accepts names in 商品 and 連結', async () => {
    expect((await ask('商品 永續享利'))[0].text).toContain('• 金色榮耀');
    const link = (await ask('連結 好勢承雙'))[0].text;
    expect(link).toContain('(DMA124)');
    expect(link).toContain('(DMA125)');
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
    await handleText('訂閱 DMA083', 'U1', data, users); // 已在好利成彰內，不重複
    const [t] = (await handleText('淨值', 'U1', data, users)).map((m) => m.text);
    expect(t).toContain('《好利成彰》');
    expect(t.match(/DMA083/g)).toHaveLength(1);
    expect(t.indexOf('DMA114/115')).toBeGreaterThan(t.indexOf('《好利成彰》'));
    expect(t.indexOf('DMA118/119')).toBeLessThan(t.indexOf('《好利成彰》'));
    const list = await handleText('我的標的', 'U1', data, users);
    expect(list[0].text).toContain('《好利成彰》整個商品');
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

  it('lists the products a fund is on', async () => {
    const r = await handleText('商品 dma094', 'U1', data, memUsers());
    expect(r[0].text).toContain('貝萊德-ESG永續享利(DMA094/095)');
    expect(r[0].text).toContain('上架商品（2）');
    expect(r[0].text).toContain('• 好利成彰\n');
    expect(r[0].text).not.toContain('UA0053');
    expect(r[0].text).toContain('• 金色榮耀\n');
    expect(r[0].text).toContain('最新淨值：9.31（2026/12/10）');
    const multi = await handleText('商品 DMA083', 'U1', data, memUsers());
    expect(multi[0].text).toContain('上架商品（4）');
  });

  it('asks where to place a multi-product fund and uses the choice', async () => {
    const users = memUsers();
    const r = await handleText('訂閱 DMA094', 'U1', data, users);
    expect(r[1].text).toContain('上架在 2 個商品');
    expect(r[1].quickReply!.items.map((i) => i.action.data)).toEqual(['place:DMA094:好利成彰', 'place:DMA094:金色榮耀']);
    let [t] = (await handleText('淨值', 'U1', data, users)).map((m) => m.text);
    expect(t).toContain('《好利成彰》');
    expect(t).not.toContain('《金色榮耀》');

    expect((await handlePostback('place:DMA094:金色榮耀', 'U1', data, users))[0].text).toContain('放在《金色榮耀》');
    [t] = (await handleText('淨值', 'U1', data, users)).map((m) => m.text);
    expect(t).toContain('《金色榮耀》');
    expect(t).not.toContain('《好利成彰》');
    expect(t.match(/DMA094\/095/g)).toHaveLength(1);

    await handleText('取消訂閱 DMA094', 'U1', data, users);
    expect(users.db.U1.placement).toEqual({});
  });

  it('does not ask for single-product funds and rejects a wrong product', async () => {
    const users = memUsers();
    expect(await handleText('訂閱 DMA128', 'U1', data, users)).toHaveLength(1);
    expect((await handleText('放在 DMA128 金色榮耀', 'U1', data, users))[0].text).toContain('沒有上架');
  });

  it('reads the legacy catalog format', () => {
    const legacy = catalogFromJSON(Object.fromEntries(buildCatalog([{ code: 'UA0093' }], [pages[1]]).funds));
    expect(legacy.funds.has('DMA128')).toBe(true);
  });
});

describe('removing one fund from a whole-product subscription', () => {
  it('keeps the product, hides the fund, and 訂閱 adds it back', async () => {
    const users = memUsers();
    await handleText('訂閱 好利成彰', 'U1', data, users);
    let [t] = (await handleText('淨值', 'U1', data, users)).map((m) => m.text);
    expect(t).toContain('DMA094/095');
    const out = await handleText('取消訂閱 DMA094', 'U1', data, users);
    expect(out[0].text).toContain('已取消訂閱 DMA094/095。');
    expect(out[0].text).toContain('《好利成彰》其他標的照常顯示；要加回，輸入「訂閱 DMA094」。');
    expect(users.db.U1.series).toEqual(['好利成彰']);
    expect(users.db.U1.excluded).toEqual({ 好利成彰: ['DMA094', 'DMA095'] });
    [t] = (await handleText('淨值', 'U1', data, users)).map((m) => m.text);
    expect(t).toContain('《好利成彰》');
    expect(t).not.toContain('DMA094/095');
    expect((await handleText('我的標的', 'U1', data, users))[0].text).toMatch(/《好利成彰》整個商品（已移除：.+）/);
    // 再取消一次：已經移除了
    expect((await handleText('取消訂閱 DMA094', 'U1', data, users))[0].text).toBe('你沒有訂閱這檔標的。');
    // 訂閱：加回
    await handleText('訂閱 DMA094', 'U1', data, users);
    expect(users.db.U1.excluded).toEqual({});
    // 只是加回商品，不另記單檔：我的標的不多一列，日後取消商品也不會留下來
    expect(users.db.U1.codes).toEqual([]);
    [t] = (await handleText('淨值', 'U1', data, users)).map((m) => m.text);
    expect(t).toContain('DMA094/095');
    await handleText('取消訂閱 好利成彰', 'U1', data, users);
    expect(users.db.U1.codes).toEqual([]);
    expect(users.db.U1.series).toEqual([]);
  });

  it('cancelling or re-subscribing the whole product clears its removed list', async () => {
    const users = memUsers();
    users.db.U1 = { codes: [], series: ['好利成彰'], excluded: { 好利成彰: ['DMA094', 'DMA095'] } };
    await handleText('取消訂閱 好利成彰', 'U1', data, users);
    expect(users.db.U1.excluded).toEqual({});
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
