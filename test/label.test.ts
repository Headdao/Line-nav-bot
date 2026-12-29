import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../src/config.js';
import { buildCatalog, catalogFromJSON, catalogToJSON } from '../src/core/report.js';
import { parseProductPage } from '../src/scraper/parse.js';
import { accountCodes, accountRep, classesStale, diffMonthly, subscriberRanking, type MonthlyReport, type StoredMonthly } from '../src/core/monthly.js';
import { allocationLine, allowsLeverage, aumLabel, aumRows, buildLabel, risksOf, controlOf, parseOverride, spiceOf, type FundLabel } from '../src/core/label.js';
import { buildProfile, type FundProfile } from '../src/core/profile.js';
import { extractPdfItems, parseProfileItems } from '../src/scraper/profile-pdf.js';
import { parseMonthlyItems } from '../src/scraper/monthly-pdf.js';
import { focusLabelOf, focusLabels, type FocusStore } from '../src/api/focus.js';
import { reviewFocus, updateMonthly, type MonthlyDeps } from '../src/job/monthly.js';
import { handleApi, type ApiData, type ApiDeps } from '../src/api/api.js';
import { DEFAULT_APP_CONFIG } from '../src/core/app-config.js';
import { memoryAlertStore } from '../src/webhook/alert-store.js';
import { perfBlock } from '../src/webhook/commands.js';

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const bytes = (f: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${f}`, import.meta.url)));
const catalog = catalogFromJSON(
  JSON.parse(JSON.stringify(catalogToJSON(buildCatalog(PRODUCTS, ['UA0054', 'UA0093', 'UA0078', 'UA0053', 'UA0081', 'UA0080', 'UA0072'].map((c) => parseProductPage(c, fx(`${c.toLowerCase()}.html`))))))),
);

const monthlyOf = async (code: string): Promise<StoredMonthly> => ({
  account: code,
  codes: accountCodes(catalog, code),
  report: parseMonthlyItems(await extractPdfItems(bytes(`monthly/${code}-2.pdf`)))!,
  pdfUrl: `https://cardif.moneydj.com/SaveFile/McpDoc/${code}-2.pdf`,
  pdfHash: 'h',
  parsedAt: '2026-12-17',
});
const profilesOf = async (...files: string[]) => {
  const out: Record<string, FundProfile> = {};
  for (const f of files) {
    const p = parseProfileItems(await extractPdfItems(bytes(`profiles/${f}.pdf`)))!;
    for (const c of p.codes) out[c] = buildProfile(c, p, undefined, { checkedAt: '2026-12-16' })!;
  }
  return out;
};

describe('label rules', () => {
  it('spice levels and fund size wording', () => {
    expect([6.9, 7, 9.99, 10, 17.9, 18, undefined].map(spiceOf)).toEqual(['不辣', '小辣', '小辣', '中辣', '中辣', '大辣', undefined]);
    expect(aumLabel('97,293,750.83 美元')).toBe('9,729 萬美元');
    expect(aumLabel('498,048,628.25 美元')).toBe('4.98 億美元');
    expect(aumLabel('97,293,750.83 美金')).toBe('9,729 萬美元');
    expect(aumLabel('82.38 億台幣')).toBe('82.4 億台幣');
    expect(aumLabel('10,726 百萬台幣')).toBe('107 億台幣');
    expect(aumLabel('47,842萬台幣')).toBe('4.78 億台幣');
    expect(aumLabel('12.19 百萬美元')).toBe('1,219 萬美元');
  });

  it('storage method from the strategy text', () => {
    expect(controlOf('本投資帳戶使用貝萊德獨家的波動度控管機制，以長期年化波動率 15% 為目標')).toEqual({ kind: '恆溫', note: '目標年化波動率15%' });
    expect(controlOf('融合適用於台股的風控指標，以控管回檔風險').kind).toBe('溫控');
    expect(controlOf('戰略型資產配置為主軸並輔以帳戶經理人的觀點').kind).toBe('常溫');
    expect(controlOf(undefined).kind).toBe('常溫');
  });

  it('趨勢得利: ETF basket, fixed volatility target, bonus payout, capital months, payout lines per class', async () => {
    const l = buildLabel({ catalog, monthly: await monthlyOf('DMA112'), profiles: await profilesOf('112-113') });
    expect(l).toMatchObject({
      name: '趨勢得利',
      codes: ['DMA112', 'DMA113'],
      manager: '貝萊德投信',
      currency: '美元',
      rr: 'RR3',
      aum: '9,729 萬美元',
      reportDate: '2026/11/30',
      vol1y: 15.7,
      spice: '中辣',
      allocation: '股票 94%（北美 54%）、現金 6%',
      allocationEstimated: true,
      method: 'ETF 組合：前五大有 5 檔 ETF',
      control: { kind: '恆溫', note: '目標年化波動率15%' },
      capitalDistMonths: 10,
      overridden: [],
    });
    expect(l.badges).toEqual(['全球股票', 'ETF 組合', '風控機制', '加碼撥回', '美元計價']);
    expect(l.distribution[0]).toMatch(/^每月第一個資產評價日撥回；NAV < 8：不撥回；8 ≦ NAV < 10.5：5.0%；10.5 ≦ NAV：5.5%；加碼：/);
    expect(l.distribution.at(-1)).toBe('DMA113 為轉投入型');
    expect(l.risks).toContain('近 12 個月有 10 個月撥回含本金');
  });

  it('台灣金贊: Taiwan concentration, fund basket, indicator-based control, one line per payout class', async () => {
    const l = buildLabel({ catalog, monthly: await monthlyOf('DMA083'), profiles: await profilesOf('083-084', '127') });
    expect(l.name).toBe('台灣金贊');
    expect(l.spice).toBe('大辣');
    expect(l.control.kind).toBe('溫控');
    expect(l.badges).toEqual(['台股', '基金組合', '風控機制', '加碼撥回']);
    expect(l.risks).toBe('台股集中（87%）、高波動（一年 39.2%）');
    expect(l.distribution).toHaveLength(3);
    expect(l.distribution[0]).toBe('DMA083（月撥現）：每月第一個資產評價日撥回；NAV≧8 撥回5%；NAV＜8 不撥回；無加碼');
    expect(l.distribution[1]).toMatch(/^DMA127（月撥現N）：.*加碼：每日比價，當NAV≧10.3/);
    expect(l.distribution[2]).toBe('DMA084 為累積型');
  });

  it('比爾\'s override replaces fields and toggles badges; invalid parts are dropped', async () => {
    const o = parseOverride({
      method: 'ETF 組合：主動式 ETF 約 5 成',
      control: { kind: '恆溫', note: '目標年化波動 15%' },
      badgesAdd: ['股債平衡', '不存在'],
      badgesRemove: ['美元計價'],
      risks: '',
      distribution: [' 淨值 8–10.5 年率 5% ', 3],
    })!;
    expect(o).toEqual({
      method: 'ETF 組合：主動式 ETF 約 5 成',
      control: { kind: '恆溫', note: '目標年化波動 15%' },
      badgesAdd: ['股債平衡'],
      badgesRemove: ['美元計價'],
      distribution: ['淨值 8–10.5 年率 5%'],
    });
    const l = buildLabel({ catalog, monthly: await monthlyOf('DMA112'), profiles: {}, override: o });
    expect(l.method).toBe('ETF 組合：主動式 ETF 約 5 成');
    expect(l.distribution).toEqual(['淨值 8–10.5 年率 5%']);
    expect(l.badges).toContain('股債平衡');
    expect(l.badges).not.toContain('美元計價');
    expect(l.overridden).toEqual(['method', 'control', 'distribution', 'badges']);
    expect(parseOverride({ risks: '  ' })).toBeUndefined();
  });

  it('spice change is reported with the monthly diff', () => {
    const r = (vol1y: number): MonthlyReport => ({ reportDate: '2026/11/30', vol1y, allocation: [], holdings: [], dists: [] });
    expect(diffMonthly('X', r(9.5), { ...r(10.5), reportDate: '2026/12/31' })).toContain('辣度 小辣 → 中辣');
  });
});

describe('focus list', () => {
  it('ranks accounts by single-fund subscribers only (whole products do not count), once per person', () => {
    expect(accountRep(catalog, 'DMA084')).toBe('DMA083');
    const ua0054 = catalog.series.find((s) => s.codes.includes('DMA115'))!;
    const ranking = subscriberRanking(catalog, [
      { codes: ['DMA112', 'DMA113'], series: [] },
      { codes: ['DMA084'], series: [] },
      { codes: ['DMA127', 'DMA112'], series: [] },
      { codes: [], series: [ua0054.name] },
      { codes: [], series: [ua0054.name] },
      { codes: [], series: [ua0054.name] },
      { codes: ['DMA999'], series: [] },
    ]);
    // 三人整個商品訂閱不讓商品裡的帳戶進排行
    for (const c of ua0054.codes) if (!['DMA112', 'DMA113', 'DMA083', 'DMA084', 'DMA127'].includes(c)) expect(ranking.some((r) => r.code === c)).toBe(false);
    expect(ranking.find((r) => r.code === 'DMA112')).toEqual({ code: 'DMA112', count: 2 });
    expect(ranking[0].count).toBe(2);
    expect(ranking.find((r) => r.code === 'DMA083')).toEqual({ code: 'DMA083', count: 2 });
    expect(ranking.some((r) => r.code === 'DMA999')).toBe(false);
  });

  it('fills the list up to its size once a month from the 15th and reports it', async () => {
    let focus = ['DMA112'];
    let reviewed: string | undefined;
    const d: MonthlyDeps = {
      fetchPdf: async () => new Uint8Array(),
      parsePdf: async () => undefined,
      getFocus: async () => focus,
      getMonthly: async () => ({}),
      saveMonthly: async () => {},
      getFocusMeta: async () => ({ reviewedMonth: reviewed, topN: 2, minCount: 1 }),
      saveFocus: async (codes, month) => void ((focus = codes), (reviewed = month)),
      getAllSubs: async () => [
        { codes: ['DMA113'], series: [] },
        { codes: ['DMA118'], series: [] },
        { codes: ['DMA118', 'DMA083'], series: [] },
      ],
    };
    expect((await reviewFocus(d, catalog, '2026-12-14')).added).toEqual([]);
    const r = await reviewFocus(d, catalog, '2026-12-15', { nameOf: (c) => `名${c}` });
    // 固定 2 檔：DMA118（2 人）補滿；DMA083（1 人）沒有超過 DMA112（DMA113 訂閱算進同帳戶，1 人），不換
    expect(r.added).toEqual([{ code: 'DMA118', count: 2 }]);
    expect(r.removed).toEqual([]);
    expect(focus).toEqual(['DMA112', 'DMA118']);
    expect(r.notices[0]).toBe('⭐ 聚焦標的輪替（固定 2 檔，依單檔訂閱人數）：換上 名DMA118（2 人）');
    // 同月不再檢查
    expect((await reviewFocus(d, catalog, '2026-12-20')).added).toEqual([]);
  });

  it('rotates out the least subscribed account when another has more (比爾 2026/12/17), ties stay', async () => {
    let focus = ['DMA112', 'DMA118', 'DMA083'];
    const subs = (code: string, n: number) => Array.from({ length: n }, () => ({ codes: [code], series: [] as string[] }));
    const d: MonthlyDeps = {
      fetchPdf: async () => new Uint8Array(),
      parsePdf: async () => undefined,
      getFocus: async () => focus,
      getMonthly: async () => ({}),
      saveMonthly: async () => {},
      getFocusMeta: async () => ({ topN: 3 }),
      saveFocus: async (codes) => void (focus = codes),
      // DMA112 5 人、DMA118 0 人、DMA083 3 人；清單外 DMA071 4 人、DMA124 3 人（跟 DMA083 並列，不換）
      getAllSubs: async () => [...subs('DMA112', 5), ...subs('DMA071', 4), ...subs('DMA083', 3), ...subs('DMA124', 3)],
    };
    const r = await reviewFocus(d, catalog, '2026-12-15', { nameOf: (c) => `名${c}` });
    expect(r.added).toEqual([{ code: 'DMA071', count: 4 }]);
    expect(r.removed).toEqual([{ code: 'DMA118', count: 0 }]);
    expect(focus).toEqual(['DMA112', 'DMA083', 'DMA071']);
    expect(r.notices[0]).toBe('⭐ 聚焦標的輪替（固定 3 檔，依單檔訂閱人數）：換上 名DMA071（4 人）；換下 名DMA118（0 人）');
    // 下個月 DMA071 與 DMA083 並列最少：先換下較晚加入的 DMA071
    d.getAllSubs = async () => [...subs('DMA112', 5), ...subs('DMA071', 3), ...subs('DMA083', 3), ...subs('DMA124', 4)];
    const r2 = await reviewFocus(d, catalog, '2027-01-15');
    expect(r2.removed).toEqual([{ code: 'DMA071', count: 3 }]);
    expect(focus).toEqual(['DMA112', 'DMA083', 'DMA124']);
  });

  it('trims a list longer than its size, dropping the later of tied accounts first', async () => {
    let focus = ['DMA112', 'DMA118', 'DMA083', 'DMA052'];
    const d: MonthlyDeps = {
      fetchPdf: async () => new Uint8Array(),
      parsePdf: async () => undefined,
      getFocus: async () => focus,
      getMonthly: async () => ({}),
      saveMonthly: async () => {},
      getFocusMeta: async () => ({ topN: 2 }),
      saveFocus: async (codes) => void (focus = codes),
      getAllSubs: async () => [{ codes: ['DMA118'], series: [] }],
    };
    const r = await reviewFocus(d, catalog, '2026-12-15');
    expect(r.removed.map((x) => x.code)).toEqual(['DMA052', 'DMA083']);
    expect(focus).toEqual(['DMA112', 'DMA118']);
  });

  it('rewrites the focus index after a rotation even when no new report was read', async () => {
    let index: Record<string, unknown> | undefined;
    const old = { account: 'DMA112', codes: ['DMA112', 'DMA113'], report: { reportDate: '2026/11/30', vol1y: 8, allocation: [], holdings: [], dists: [] }, pdfUrl: '', pdfHash: 'h', parsedAt: '2026-12-15' };
    const deps: MonthlyDeps = {
      fetchPdf: async () => new TextEncoder().encode('h'),
      parsePdf: async () => undefined,
      getFocus: async () => ['DMA112'],
      getMonthly: async () => ({ DMA112: old }),
      saveMonthly: async () => {},
      saveFocusIndex: async (i) => void (index = i),
    };
    await updateMonthly(deps, catalog, '2026-12-20', { log: () => {} });
    expect(index).toBeUndefined();
    await updateMonthly(deps, catalog, '2026-12-20', { log: () => {}, focusChanged: true });
    expect(Object.keys(index ?? {})).toEqual(['DMA112', 'DMA113']);
  });

  it('reads every code\'s monthly report and lists 淨重 per code (比爾 2026/12/17)', async () => {
    const saved: Record<string, StoredMonthly> = {};
    const archived: string[] = [];
    await updateMonthly(
      {
        fetchPdf: async (u) => bytes(`monthly/${/DMA\d{3}/.exec(u)![0]}-2.pdf`),
        parsePdf: async (b) => parseMonthlyItems(await extractPdfItems(b)),
        getFocus: async () => ['DMA083'],
        getMonthly: async () => ({}),
        saveMonthly: async (m) => void Object.assign(saved, m),
        archivePdf: async (code, month) => void archived.push(`${month}/${code}`),
      },
      catalog,
      '2026-12-17',
      { log: () => {} },
    );
    // 每個代號的月報各存一份，月份用資料日期
    expect(archived).toEqual(['2026-11/DMA083', '2026-11/DMA084', '2026-11/DMA127']);
    expect(saved.DMA083.classes?.map((c) => [c.code, c.aum])).toEqual([
      ['DMA083', '47,842萬台幣'],
      ['DMA084', '6,774萬台幣'],
      ['DMA127', '25,229萬台幣'],
    ]);
    expect(aumRows(saved.DMA083.classes)).toEqual([
      { codes: ['DMA083'], aum: '4.78 億台幣' },
      { codes: ['DMA084'], aum: '6,774 萬台幣' },
      { codes: ['DMA127'], aum: '2.52 億台幣' },
    ]);
    const label = buildLabel({ catalog, monthly: saved.DMA083, profiles: {} });
    expect(label.aumByCode?.length).toBe(3);
    // 同規模的代號併一列；只有一個代號不列
    expect(aumRows([{ code: 'DMA112', aum: '1 億美元', reportDate: 'x', pdfUrl: '' }, { code: 'DMA113', aum: '1 億美元', reportDate: 'x', pdfUrl: '' }])).toEqual([{ codes: ['DMA112', 'DMA113'], aum: '1 億美元' }]);
    expect(aumRows([{ code: 'DMA112', aum: '1 億美元', reportDate: 'x', pdfUrl: '' }])).toBeUndefined();
  });

  it('re-reads an account when another code\'s report is still last month\'s, and reuses an identical PDF', async () => {
    const saved: Record<string, StoredMonthly> = {};
    const month = { DMA083: '2026/11/30', DMA084: '2026/10/31', DMA127: '2026/11/30' } as Record<string, string>;
    const parsePdf = vi.fn(async (b: Uint8Array) => {
      const code = new TextDecoder().decode(b);
      return { reportDate: month[code], aum: `${code} 1 億台幣`, allocation: [{ name: '現金', pct: 100 }], holdings: [], dists: [] };
    });
    const deps: MonthlyDeps = {
      fetchPdf: async (u) => new TextEncoder().encode(/DMA127/.test(u) ? 'DMA083' : /DMA\d{3}/.exec(u)![0]),
      parsePdf,
      getFocus: async () => ['DMA083'],
      getMonthly: async () => ({ ...saved }),
      saveMonthly: async (m) => void Object.assign(saved, m),
      archivePdf: async (code) => void archived.push(code),
    };
    const archived: string[] = [];
    await updateMonthly(deps, catalog, '2026-12-17', { log: () => {} });
    // DMA127 跟 DMA083 同一份檔：不再解析，也不另存
    expect(parsePdf).toHaveBeenCalledTimes(2);
    expect(archived).toEqual(['DMA083', 'DMA084']);
    expect(classesStale(saved.DMA083)).toBe(true);
    // 隔天 DMA084 換成 11 月：代表代號沒變也會重讀
    month.DMA084 = '2026/11/30';
    await updateMonthly(deps, catalog, '2026-12-18', { log: () => {} });
    expect(saved.DMA083.classes?.map((c) => c.reportDate)).toEqual(['2026/11/30', '2026/11/30', '2026/11/30']);
    expect(classesStale(saved.DMA083)).toBe(false);
    // 都跟上之後不再讀
    parsePdf.mockClear();
    await updateMonthly(deps, catalog, '2026-12-19', { log: () => {} });
    expect(parsePdf).not.toHaveBeenCalled();
  });

  it('does not add accounts with fewer subscribers than minCount (default 3)', async () => {
    let focus = ['DMA112'];
    const d: MonthlyDeps = {
      fetchPdf: async () => new Uint8Array(),
      parsePdf: async () => undefined,
      getFocus: async () => focus,
      getMonthly: async () => ({}),
      saveMonthly: async () => {},
      getFocusMeta: async () => ({}),
      saveFocus: async (codes) => void (focus = codes),
      getAllSubs: async () => [
        { codes: ['DMA118'], series: [] },
        { codes: ['DMA118', 'DMA083'], series: [] },
        { codes: ['DMA118'], series: [] },
      ],
    };
    const r = await reviewFocus(d, catalog, '2026-12-17');
    // 清單未滿也要至少 3 人才補
    expect(r.added).toEqual([{ code: 'DMA118', count: 3 }]);
    expect(focus).toEqual(['DMA112', 'DMA118']);
  });

  it('review fixes: single-region equity keeps its region, negated leverage, tiny AUM units, wording', () => {
    const rep = (allocation: { name: string; pct: number }[]) => ({ reportDate: '2026/11/30', allocation, holdings: [], dists: [] });
    expect(allocationLine(rep([{ name: '台灣股票', pct: 87.28 }, { name: '現金', pct: 12.72 }]))).toBe('股票 87%（台灣 87%）、現金 13%');
    expect(allocationLine(rep([{ name: '股票', pct: 50 }, { name: '債券', pct: 50 }]))).toBe('股票 50%、債券 50%');
    expect(allocationLine(rep([{ name: '多重資產', pct: 60 }, { name: '現金', pct: 40 }]))).toBe('多元資產 60%、現金 40%');
    expect(allowsLeverage('本帳戶不得投資於槓桿或反向型 ETF。')).toBe(false);
    expect(allowsLeverage('得投資槓桿型或反向型 ETF，以避險為目的。')).toBe(true);
    expect(aumLabel('12,345 千美元')).toBe('1,235 萬美元');
    expect(aumLabel('3,210 美元')).toBe('3,210 美元');
    expect(risksOf(rep([{ name: '美國股票', pct: 95 }]), '')).toBe('高股票比重（95%）');
  });

  it('writes the focus index for the text query, which then shows a spice line', async () => {
    let index: Record<string, unknown> = {};
    const store: Record<string, StoredMonthly> = {};
    const report = { reportDate: '2026/11/30', vol1y: 15.7, aum: '1 美元', allocation: [{ name: '現金', pct: 100 }], holdings: [], dists: [] };
    await updateMonthly(
      {
        fetchPdf: async (u) => new TextEncoder().encode(u),
        parsePdf: async () => report,
        getFocus: async () => ['DMA112'],
        getMonthly: async () => ({}),
        saveMonthly: async (m) => void Object.assign(store, m),
        saveFocusIndex: async (i) => void (index = i),
      },
      catalog,
      '2026-12-15',
      { log: () => {} },
    );
    expect(index).toMatchObject({ DMA112: { account: 'DMA112', vol1y: 15.7, spice: '中辣' }, DMA113: { account: 'DMA112', vol1y: 15.7, spice: '中辣' } });
    const navs = Object.fromEntries([...catalog.funds.keys()].map((c) => [c, { date: '2026/12/10', nav: '9.31' }]));
    const b = perfBlock({ catalog, navs, focusIndex: index as never }, 'DMA112');
    expect(b).toContain('🌶️ 辣度：中辣（一年波動 15.7%）');
    expect(b).not.toMatch(/liff|https?:/i);
  });
});

describe('focus API', () => {
  const store = (focus: string[], overrides: Record<string, unknown> = {}): FocusStore => ({
    getFocus: async () => focus,
    getMonthly: async (a) => Object.fromEntries(await Promise.all(a.filter((x) => ['DMA112', 'DMA083'].includes(x)).map(async (x) => [x, await monthlyOf(x)]))),
    getOverrides: async () => overrides,
    getProfiles: async () => profilesOf('112-113', '083-084', '127'),
  });

  it('lists labels in focus order, skipping accounts without a report and duplicates of one account', async () => {
    const labels = await focusLabels(store(['DMA112', 'DMA113', 'DMA083', 'DMA118', 'DMA999']), catalog);
    expect(labels.map((l) => l.account)).toEqual(['DMA112', 'DMA083']);
    expect((await focusLabelOf(store(['DMA083']), catalog, 'DMA127'))?.name).toBe('台灣金贊');
    expect(await focusLabelOf(store(['DMA083']), catalog, 'DMA112')).toBeUndefined();
  });

  it('GET /api/focus and the fund page label', async () => {
    const s = store(['DMA112']);
    const data: ApiData = { catalog, navs: {} };
    const deps: ApiDeps = {
      loadData: async () => data,
      getConfig: async () => DEFAULT_APP_CONFIG,
      getHistory: async () => undefined,
      users: { getSubs: async () => ({ codes: [], series: [] }), setSubs: async () => {} },
      ensureUser: async () => {},
      verify: async () => undefined,
      recordOpen: async () => {},
      alerts: memoryAlertStore().store,
      focusLabels: (d) => focusLabels(s, d.catalog),
      focusLabelOf: (d, c) => focusLabelOf(s, d.catalog, c),
    };
    const res = await handleApi({ method: 'GET', path: '/api/focus' }, deps);
    expect(res.headers['Cache-Control']).toMatch(/public/);
    const body = JSON.parse(res.body) as { reportDate: string; labels: FundLabel[]; badges: string[]; spiceLevels: unknown[] };
    expect(body.reportDate).toBe('2026/11/30');
    expect(body.labels[0].name).toBe('趨勢得利');
    expect(body.badges).toHaveLength(8);
    expect(body.spiceLevels.at(-1)).toEqual({ spice: '大辣', max: null });
    expect(JSON.parse((await handleApi({ method: 'GET', path: '/api/funds/DMA113' }, deps)).body).label.account).toBe('DMA112');
    expect(JSON.parse((await handleApi({ method: 'GET', path: '/api/funds/DMA118' }, deps)).body).label).toBeNull();
    // 沒接標示：空清單
    const bare = JSON.parse((await handleApi({ method: 'GET', path: '/api/focus' }, { ...deps, focusLabels: undefined })).body);
    expect(bare).toMatchObject({ reportDate: null, labels: [] });
    expect(JSON.stringify(body)).not.toMatch(/個人整理|非官方/);
  });
});
