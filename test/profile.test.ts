import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { extractPdfItems, noteRefs, parseProfileItems, type ParsedProfilePdf } from '../src/scraper/profile-pdf.js';
import { parseBasicPage } from '../src/scraper/basic.js';
import { classifyRule, nextBaseDate, ruleSentence } from '../src/core/dist-rule.js';
import { buildProfile, fromStored, toStored, type FundProfile } from '../src/core/profile.js';
import { profilesDue, updateProfiles, type ProfileDeps } from '../src/job/profiles.js';
import { PRODUCTS } from '../src/config.js';
import { buildCatalog } from '../src/core/report.js';
import { parseProductPage } from '../src/scraper/parse.js';
import { handleBaseDateCommand, parseBaseDateCommand } from '../src/webhook/base-date.js';
import { perfBlock, type BotData } from '../src/webhook/commands.js';

const pdf = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/profiles/${name}.pdf`, import.meta.url)));
const parse = async (name: string) => parseProfileItems(await extractPdfItems(pdf(name)))!;
const mcp01 = (code: string) => {
  const dir = new URL(`./fixtures/probe/${code}/`, import.meta.url);
  return readFileSync(new URL(readdirSync(dir).find((n) => n.startsWith('mcp01__'))!, dir), 'utf8');
};
const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const catalog = buildCatalog(PRODUCTS, ['UA0054', 'UA0093', 'UA0078', 'UA0053', 'UA0081', 'UA0080', 'UA0072'].map((c) => parseProductPage(c, fx(`${c.toLowerCase()}.html`))));

describe('投資帳戶介紹 PDF', () => {
  it('reads fields, the note a field cites, and the table under that note (DMA003/004)', async () => {
    const p = await parse('003-004');
    expect(p.codes).toEqual(['DMA003', 'DMA004']);
    expect(p.fields.DMA003['計價幣別']).toBe('美元');
    expect(p.fields.DMA003['提減（撥回）基準日或頻率']).toBe('有（註 3）');
    expect(p.refs.DMA003['提減（撥回）基準日或頻率']).toEqual(['3']);
    expect(p.notes['3'].text).toMatch(/^基準日為每月 1 日、16 日，如遇非資產評價日時則順延至次一資產評價日/);
    expect(p.notes['3'].tables?.[0].rows[0]).toEqual(['適用時點', '2014 年 7 月 16 日起']);
    expect(p.notes['3'].tables?.[0].rows[1].slice(0, 2)).toEqual(['每單位資產提減 ( 撥回 )金額 ( 美元 )', '0.025']);
    // 投資策略的值比欄位名高出好幾行，也要整段歸在投資策略
    expect(p.fields.DMA003['投資策略']).toMatch(/^藉由聯博獨特的 DAA 動態資產配置.*嚴控市場波動風險。$/);
  });

  it('splits values by column when two classes differ (DMA083 月撥現 / DMA084 累積)', async () => {
    const p = await parse('083-084');
    expect(p.fields.DMA083['提減（撥回）基準日或頻率']).toBe('每月第一個資產評價日');
    expect(p.fields.DMA084['提減（撥回）基準日或頻率']).toBe('無');
    expect(p.fields.DMA084['保管銀行']).toBe('台新銀行'); // 只寫一次的欄位兩檔共用
    expect(p.fields.DMA083['投資策略']).toMatch(/^本全權委託投資帳戶長期追求台灣加權股價指數報酬率/);
    expect(p.fields.DMA083['投資帳戶委託人']).toBe('法商法國巴黎人壽保險股份有限公司台灣分公司');
  });

  it('reads values that start left of centred code headers (DMA118／119, 比爾 2026/12/17)', async () => {
    const p = await parse('118-119');
    expect(p.codes).toEqual(['DMA118', 'DMA119']);
    const f = p.fields.DMA118;
    expect(f['適合之客戶風險屬性']).toBe('依本公司投資風險屬性評估結果，適合屬性為穩健型/成長型/積極型之客戶。');
    expect(f['投資範圍']).toBe('投資於基金與指數股票型基金(ETF)');
    expect(f['投資策略']).toMatch(/^雙核心股票部位，雙風控股債防護\n．Alpha增益:十全十美選股法/);
    expect(f['投資策略']).toMatch(/即時調節相關曝險部位。$/);
    expect(f['提減（撥回）基準日或頻率']).toBe('每月第16日，如遇假日遞延');
    expect(f['加碼機制']).toBe('每日比價，當NAV>10.25，每月加碼撥回0.8%(年化9.6%)，每月以一次為限。');
    expect(p.fields.DMA119).toEqual(f);
    // 欄位名不能是值的一部分
    expect(Object.keys(f).some((k) => /穩健型|ETF|雙風控|Alpha|十全/.test(k))).toBe(false);
  });

  it('keeps per-class columns in the centred-header layout (DMA124 月撥現 / DMA125 累積)', async () => {
    const p = await parse('124-125');
    expect(p.fields.DMA124['提減（撥回）基準日或頻率']).toBe('每月第16日，如非營業日則順延至次一營業日');
    expect(p.fields.DMA125['提減（撥回）基準日或頻率']).toBe('無');
    expect(p.fields.DMA125['加碼機制']).toBe('無');
    expect(p.fields.DMA125['投資範圍']).toBe('投資於境內基金與指數股票型基金(ETF)');
  });

  it('handles a code split into pieces (「DMA1」「27」) and RR in the PDF', async () => {
    const p = await parse('127');
    expect(p.codes).toEqual(['DMA127']);
    expect(p.fields.DMA127['風險等級']).toBe('RR4');
    expect(p.fields.DMA127['每單位資產提減（撥回）金額或年率']).toBe('8≦NAV：5%\nNAV＜8：不撥回');
    const q = await parse('031-032');
    expect(q.codes).toEqual(['DMA031', 'DMA032']);
    expect(q.fields.DMA031['提減（撥回）基準日或頻率']).toBe('每月第十六日');
  });

  it('reads notes numbered 註一、註二 (DMA007/008) and quarterly rules (DMA017/018)', async () => {
    const p = await parse('007-008');
    expect(Object.keys(p.notes)).toEqual(['1', '2', '3', '4', '5']);
    expect(p.notes['3'].text).toMatch(/^基準日為每月第一個資產評價日/);
    const q = await parse('017-018');
    expect(classifyRule(q.fields.DMA017['提減（撥回）基準日或頻率'])).toEqual({ kind: 'nthTradingDayOfMonth', n: 1, months: [1, 4, 7, 10] });
  });

  it('noteRefs reads 「（註 2、8）」「(註5)」「（註2、註3）」', () => {
    expect(noteRefs('管理費（ 註 2、8）')).toEqual(['2', '8']);
    expect(noteRefs('(註5)')).toEqual(['5']);
    expect(noteRefs('年率（註2、註3）')).toEqual(['2', '3']);
    expect(noteRefs('管理費（註3/註4）')).toEqual(['3', '4']);
  });

  it('returns undefined for a PDF without DMA codes', () => {
    expect(parseProfileItems([{ str: '其他文件', x: 10, y: 100, w: 40, h: 10 }])).toBeUndefined();
  });
});

describe('帳戶基本資料頁 mcp01', () => {
  it('reads RR and the profile link; DMA127 links straight to the PDF', () => {
    const b = parseBasicPage(mcp01('DMA127'))!;
    expect(b.rr).toBe('RR4');
    expect(b.fields['受委託投資管理公司']).toBe('台新證券投資信託股份有限公司');
    expect(b.profileUrl).toBe('https://life.cardif.com.tw/documents/418719/1546575/127.pdf');
    expect(parseBasicPage(mcp01('DMA003'))!.profileUrl).toBe('https://life.cardif.com.tw/dma003');
  });
});

describe('撥回基準日規則', () => {
  it.each([
    ['每月第一個資產評價日', { kind: 'nthTradingDayOfMonth', n: 1 }],
    ['每月第一 個 資 產 評 價 日', { kind: 'nthTradingDayOfMonth', n: 1 }],
    ['每月第十六個資產評價日（如遇非評價日時則順延至次一評價日）', { kind: 'nthTradingDayOfMonth', n: 16 }],
    ['每月第 12 個資產評價日', { kind: 'nthTradingDayOfMonth', n: 12 }],
    ['每月最後一個資產評價日', { kind: 'lastTradingDayOfMonth' }],
    ['每月 16 日', { kind: 'daysOfMonthRollForward', days: [16] }],
    ['每月第十六日', { kind: 'daysOfMonthRollForward', days: [16] }],
    ['每月第16個日曆日', { kind: 'daysOfMonthRollForward', days: [16] }],
    ['每月第 16 日，如遇假日遞延', { kind: 'daysOfMonthRollForward', days: [16] }],
    ['每月第1日與第16日', { kind: 'daysOfMonthRollForward', days: [1, 16] }],
    ['每月第1日、16日', { kind: 'daysOfMonthRollForward', days: [1, 16] }],
    ['無', { kind: 'none' }],
    ['有（註 3）', { kind: 'unknown' }],
    ['依投信通知', { kind: 'unknown' }],
    ['每月第 0 個資產評價日', { kind: 'unknown' }],
    ['每月第 99 個資產評價日', { kind: 'unknown' }],
    ['每季（每年 1、13 月）第一個資產評價日', { kind: 'unknown' }],
  ])('%s', (text, kind) => expect(classifyRule(text)).toEqual(kind));

  it('finds the rule sentence inside a note', () => {
    expect(ruleSentence('基準日為每月 1 日、16 日，如遇非資產評價日時則順延至次一資產評價日 ( 首次基準日為…')).toBe(
      '基準日為每月 1 日、16 日，如遇非資產評價日時則順延至次一資產評價日',
    );
  });

  it('keeps parentheses that belong to the rule, cuts at 「（首次…」', () => {
    expect(ruleSentence('基準日為每季（每年 1、4、7 及 10 月）第一個資產評價日，如遇非資產評價日時則順延；首次…')).toBe(
      '基準日為每季（每年 1、4、7 及 10 月）第一個資產評價日，如遇非資產評價日時則順延',
    );
  });

  it('finds last month\'s base date that rolled forward into this month', () => {
    // 2027/12/31 放假（2028 元旦補假），順延到 2028/1/3（一）
    expect(nextBaseDate({ kind: 'daysOfMonthRollForward', days: [31] }, '2028-01-01')?.date).toBe('2028/01/03');
  });

  it('computes the next base date across holidays, weekends and the year end', () => {
    const first = { kind: 'nthTradingDayOfMonth', n: 1 } as const;
    // 2027/1/1 元旦（五），1/2–1/3 週末
    expect(nextBaseDate(first, '2026-12-16')).toEqual({ date: '2027/01/04' });
    // 2027/1/16 是星期六，順延到 1/18
    expect(nextBaseDate({ kind: 'daysOfMonthRollForward', days: [16] }, '2026-12-17')?.date).toBe('2027/01/18');
    // 當天就是基準日
    expect(nextBaseDate({ kind: 'daysOfMonthRollForward', days: [16] }, '2026-12-16')?.date).toBe('2026/12/16');
    // 12/25 行憲紀念日不算評價日
    expect(nextBaseDate({ kind: 'lastTradingDayOfMonth' }, '2026-12-01')?.date).toBe('2026/12/31');
    expect(nextBaseDate({ kind: 'nthTradingDayOfMonth', n: 1, months: [1, 4, 7, 10] }, '2027-01-05')?.date).toBe('2027/04/01');
    // 2028 年假日表已補：不再標記
    expect(nextBaseDate(first, '2027-12-20')).toEqual({ date: '2028/01/03' });
    // 2028 春節 1/24～1/28 放假，2 月第一個評價日是 2/1；5/28 端午補假在 5/29，6 月照常
    expect(nextBaseDate({ kind: 'daysOfMonthRollForward', days: [24] }, '2028-01-20')?.date).toBe('2028/01/31');
    expect(nextBaseDate({ kind: 'daysOfMonthRollForward', days: [29] }, '2028-05-20')?.date).toBe('2028/05/30');
    // 2029 年還沒有假日表：日期照算，標記要補
    expect(nextBaseDate(first, '2028-12-20')).toEqual({ date: '2029/01/01', missingHolidayYear: 2029 });
    expect(nextBaseDate({ kind: 'none' }, '2026-12-16')).toBeUndefined();
    expect(nextBaseDate({ kind: 'unknown' }, '2026-12-16')).toBeUndefined();
  });
});

describe('profiles', () => {
  it('takes the rule from the cited note when the field only says 有（註 3）, and keeps only cited notes', async () => {
    const p = buildProfile('DMA003', await parse('003-004'), parseBasicPage(mcp01('DMA003')), { checkedAt: '2026-12-16' })!;
    expect(p.distRule).toBe('每月 1 日、16 日，如遇非資產評價日時則順延至次一資產評價日');
    expect(p.distRuleKind).toEqual({ kind: 'daysOfMonthRollForward', days: [1, 16] });
    expect(Object.keys(p.notes!).sort()).toEqual(['1', '2', '3', '4']);
    expect(p.notes!['3'].refBy).toEqual(['提減（撥回）基準日或頻率']);
    expect(p.rr).toMatch(/^RR\d$/);
  });

  it('accumulating class gets kind none', async () => {
    const p = buildProfile('DMA084', await parse('083-084'), undefined, { checkedAt: '2026-12-16' })!;
    expect(p.distRuleKind).toEqual({ kind: 'none' });
  });

  it('round-trips through Firestore without nested arrays', async () => {
    const p = buildProfile('DMA003', await parse('003-004'), undefined, { checkedAt: '2026-12-16' })!;
    const stored = toStored(p);
    const tables = (stored.notes as Record<string, { tables?: { rows: unknown[] }[] }>)['3'].tables!;
    expect(tables[0].rows.every((r) => !Array.isArray(r))).toBe(true);
    expect(fromStored(stored)).toEqual(p);
  });
});

describe('monthly update job', () => {
  const parsed: Record<string, ParsedProfilePdf> = {};
  async function deps(store: Record<string, FundProfile> = {}): Promise<ProfileDeps & { store: Record<string, FundProfile>; parsePdf: ReturnType<typeof vi.fn>; fetchPdf: ReturnType<typeof vi.fn> }> {
    // 測試用：一份「涵蓋全部代號」的 PDF（每個代號都用 DMA112 的欄位）
    if (!parsed['112-113']) {
      const p = await parse('112-113');
      const codes = [...catalog.funds.keys()];
      parsed['112-113'] = {
        ...p,
        codes,
        fields: Object.fromEntries(codes.map((c) => [c, p.fields.DMA112])),
        refs: Object.fromEntries(codes.map((c) => [c, p.refs.DMA112])),
      };
    }
    return {
      store,
      fetchBasic: async (c) => ({ fields: { 受委託投資管理公司: `投信${c}` }, rr: 'RR3', profileUrl: `https://life.cardif.com.tw/${c}` }),
      fetchPdf: vi.fn(async (url: string) => new TextEncoder().encode(`%PDF-${url}`)),
      parsePdf: vi.fn(async () => parsed['112-113']),
      getProfiles: async (codes) => Object.fromEntries(codes.filter((c) => store[c]).map((c) => [c, store[c]])),
      saveProfiles: async (p) => void Object.assign(store, p),
    };
  }

  it('scans each group once a month, skips unchanged PDFs, and keeps manual rules', async () => {
    const d = await deps();
    const r = await updateProfiles(d, catalog, '2026-12-16', { log: () => {} });
    expect(r.failed).toEqual([]);
    expect(d.store.DMA112.distRuleKind).toEqual({ kind: 'nthTradingDayOfMonth', n: 1 });
    expect(d.store.DMA112.basic).toEqual({ 受委託投資管理公司: '投信DMA112' });
    const heads = d.fetchPdf.mock.calls.length;
    expect(heads).toBeLessThan(catalog.funds.size); // 同組只抓一次

    // 同一個月再跑：都檢查過了，不抓
    d.fetchPdf.mockClear();
    await updateProfiles(d, catalog, '2026-12-20', { log: () => {} });
    expect(d.fetchPdf).not.toHaveBeenCalled();
    expect(profilesDue([...catalog.funds.keys()], d.store, '2027-01-02').length).toBe(catalog.funds.size);

    // 下個月：PDF 一樣就不重新解析；手動規則保留
    d.store.DMA112 = { ...d.store.DMA112, manual: true, distRule: '每月 16 日', distRuleKind: { kind: 'daysOfMonthRollForward', days: [16] } };
    d.parsePdf.mockClear();
    await updateProfiles(d, catalog, '2027-01-04', { log: () => {} });
    expect(d.parsePdf).not.toHaveBeenCalled();
    expect(d.store.DMA112.distRule).toBe('每月 16 日');
    expect(d.store.DMA112.checkedAt).toBe('2027-01-04');

    // 強制重抓（解析程式修好之後）：PDF 沒變也重新解析；手動規則一樣保留
    await updateProfiles(d, catalog, '2027-01-05', { force: true, log: () => {} });
    expect(d.parsePdf).toHaveBeenCalled();
    expect(d.store.DMA112.distRule).toBe('每月 16 日');
  });

  it('notifies when a rule changes or cannot be recognised', async () => {
    const d = await deps();
    await updateProfiles(d, catalog, '2026-12-16', { log: () => {} });
    // 下個月 PDF 改版，規則變了
    d.fetchPdf.mockImplementation(async (url: string) => new TextEncoder().encode(`%PDF-v2-${url}`));
    const changed = structuredClone(parsed['112-113']);
    for (const c of changed.codes) changed.fields[c]['提減（撥回）基準日或頻率'] = '每月 16 日';
    d.parsePdf.mockResolvedValue(changed);
    const r = await updateProfiles(d, catalog, '2027-01-04', { log: () => {} });
    expect(r.notices.some((n) => n.includes('DMA112 撥回基準日規則變了：「每月第一個資產評價日」→「每月 16 日」'))).toBe(true);
    expect(r.notices.some((n) => n.includes('投資帳戶介紹 PDF 有更新'))).toBe(true);
  });

  it('keeps the old PDF data when a download fails, and reports when nothing could be fetched', async () => {
    const d = await deps();
    await updateProfiles(d, catalog, '2026-12-16', { log: () => {} });
    const before = d.store.DMA112.fields;
    d.fetchPdf.mockRejectedValue(new Error('down'));
    await updateProfiles(d, catalog, '2027-01-04', { log: () => {} });
    expect(d.store.DMA112.fields).toEqual(before);
    expect(d.store.DMA112.distRule).toBe('每月第一個資產評價日');

    const empty = await deps();
    empty.fetchBasic = async () => {
      throw new Error('down');
    };
    empty.fetchPdf.mockRejectedValue(new Error('down'));
    const r = await updateProfiles(empty, catalog, '2026-12-16', { log: () => {} });
    expect(r.updated).toBe(0);
    expect(r.notices.at(-1)).toMatch(/都沒抓到/);
  });
});

describe('monthly update job: retries', () => {
  async function setup() {
    const store: Record<string, FundProfile> = {};
    const p112 = await parse('112-113');
    const d = {
      store,
      fetchBasic: async () => ({ fields: { 成立日期: '2023/06/26' }, rr: 'RR3', profileUrl: 'https://life.cardif.com.tw/x' }),
      fetchPdf: vi.fn(async (url: string): Promise<Uint8Array> => new TextEncoder().encode(`%PDF-${url}`)),
      parsePdf: vi.fn(async (): Promise<ParsedProfilePdf | undefined> => p112),
      getProfiles: async (codes: string[]) => Object.fromEntries(codes.filter((c) => store[c]).map((c) => [c, store[c]])),
      saveProfiles: async (p: Record<string, FundProfile>) => void Object.assign(store, p),
    };
    return { d, store, p112 };
  }

  it('a failed download does not mark the month as checked, so tomorrow tries again', async () => {
    const { d, store } = await setup();
    d.fetchPdf.mockRejectedValue(new Error('down'));
    await updateProfiles(d, catalog, '2026-12-16', { log: () => {} });
    expect(store.DMA112.checkedAt).toBe('');
    expect(store.DMA112.rr).toBe('RR3'); // 帳戶頁的資料照存
    expect(profilesDue(['DMA112'], store, '2026-12-17')).toEqual(['DMA112']);
    d.fetchPdf.mockImplementation(async (url: string) => new TextEncoder().encode(`%PDF-${url}`));
    await updateProfiles(d, catalog, '2026-12-17', { log: () => {} });
    expect(store.DMA112.checkedAt).toBe('2026-12-17');
    expect(store.DMA112.distRule).toBe('每月第一個資產評價日');
  });

  it('a PDF that does not list the code keeps the old PDF content and date', async () => {
    const { d, store, p112 } = await setup();
    await updateProfiles(d, catalog, '2026-12-16', { log: () => {} });
    const before = store.DMA112;
    d.fetchPdf.mockImplementation(async (url: string) => new TextEncoder().encode(`%PDF-v2-${url}`));
    d.parsePdf.mockResolvedValue({ ...p112, codes: ['DMA999'], fields: { DMA999: {} }, refs: {} });
    const r = await updateProfiles(d, catalog, '2027-01-04', { log: () => {} });
    expect(store.DMA112.fields).toEqual(before.fields);
    expect(store.DMA112.pdfHash).toBe(before.pdfHash);
    expect(store.DMA112.checkedAt).toBe('2026-12-16');
    expect(r.failed).toContain('DMA112');
  });

  it('a manual rule saved before any scan still gets its PDF fields', async () => {
    const { d, store } = await setup();
    // 「基準日」指令只寫規則，不寫 checkedAt
    store.DMA112 = fromStored({ distRule: '每月 16 日', distRuleKind: { kind: 'daysOfMonthRollForward', days: [16] }, manual: true })!;
    expect(profilesDue(['DMA112'], store, '2026-12-16')).toEqual(['DMA112']);
    await updateProfiles(d, catalog, '2026-12-16', { log: () => {} });
    expect(store.DMA112.fields['計價幣別']).toBe('美元');
    expect(store.DMA112.distRule).toBe('每月 16 日');
    expect(store.DMA112.manual).toBe(true);
  });
});

describe('monthly update job: blocked by the site', () => {
  it('when every PDF download is 403, notifies once and skips the rest of the month', async () => {
    const store: Record<string, FundProfile> = {};
    let blockedMonth: string | undefined;
    const fetchPdf = vi.fn(async (url: string): Promise<Uint8Array> => {
      throw Object.assign(new Error(`HTTP 403 ${url}`), { status: 403 });
    });
    const d: ProfileDeps = {
      fetchBasic: async () => ({ fields: {}, rr: 'RR3', profileUrl: 'https://life.cardif.com.tw/x' }),
      fetchPdf,
      parsePdf: vi.fn(),
      getProfiles: async (codes) => Object.fromEntries(codes.filter((c) => store[c]).map((c) => [c, store[c]])),
      saveProfiles: async (p) => void Object.assign(store, p),
      getBlockedMonth: async () => blockedMonth,
      setBlockedMonth: async (m) => void (blockedMonth = m),
    };
    const r = await updateProfiles(d, catalog, '2026-12-16', { log: () => {} });
    expect(blockedMonth).toBe('2026-12');
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toMatch(/HTTP 403.*npm run profiles:local/);

    // 同月隔天：不再下載、不再通知
    fetchPdf.mockClear();
    const again = await updateProfiles(d, catalog, '2026-12-17', { log: () => {} });
    expect(fetchPdf).not.toHaveBeenCalled();
    expect(again.notices).toEqual([]);

    // 手動 PROFILES=1 照樣試；下個月也會再試
    await updateProfiles(d, catalog, '2026-12-17', { force: true, log: () => {} });
    expect(fetchPdf).toHaveBeenCalled();
    fetchPdf.mockClear();
    await updateProfiles(d, catalog, '2027-01-04', { log: () => {} });
    expect(fetchPdf).toHaveBeenCalled();
  });

  it('a mix of 403 and other failures keeps retrying daily', async () => {
    let n = 0;
    let blockedMonth: string | undefined;
    const d: ProfileDeps = {
      fetchBasic: async () => ({ fields: {}, profileUrl: 'https://life.cardif.com.tw/x' }),
      fetchPdf: async () => {
        throw n++ % 2 ? new Error('timeout') : Object.assign(new Error('HTTP 403'), { status: 403 });
      },
      parsePdf: vi.fn(),
      getProfiles: async () => ({}),
      saveProfiles: async () => {},
      getBlockedMonth: async () => blockedMonth,
      setBlockedMonth: async (m) => void (blockedMonth = m),
      concurrency: 1,
    };
    const r = await updateProfiles(d, catalog, '2026-12-16', { log: () => {} });
    expect(blockedMonth).toBeUndefined();
    expect(r.notices.at(-1)).toMatch(/明天再試/);
  });
});

describe('text query and admin command', () => {
  const navs = Object.fromEntries([...catalog.funds.keys()].map((c) => [c, { date: '2026/12/10', nav: '9.31' }]));
  const data: BotData = {
    catalog,
    navs,
    today: '2026-12-16',
    profileIndex: { DMA118: { rule: '每月第一個資產評價日', kind: { kind: 'nthTradingDayOfMonth', n: 1 } } },
  };

  it('adds the next base date with the rule to a direct code query, even before perf exists', () => {
    const b = perfBlock(data, 'DMA118');
    expect(b).toContain('📅 下一次撥回基準日 2027/01/04（每月第一個資產評價日）');
    // 撥回警語只在整則最下方的統一警語裡（比爾 12/17）
    expect(b).not.toMatch(/撥回機制來源可能為本金/);
  });

  it('shows only the wording when the rule is unknown, and nothing for 無', () => {
    expect(perfBlock({ ...data, profileIndex: { DMA118: { rule: '依投信通知', kind: { kind: 'unknown' } } } }, 'DMA118')).toContain('📅 撥回基準日：依投信通知');
    expect(perfBlock({ ...data, profileIndex: { DMA118: { rule: '無', kind: { kind: 'none' } } } }, 'DMA118')).toBe('');
  });

  it('「基準日 DMA118 …」sets the rule for the whole group', async () => {
    const cmd = parseBaseDateCommand('基準日 dma118 每月 16 日')!;
    expect(cmd).toEqual({ code: 'DMA118', rule: '每月 16 日' });
    const setManualRule = vi.fn(async () => {});
    const out = await handleBaseDateCommand(cmd, data, { setManualRule }, '2026-12-16');
    expect(setManualRule).toHaveBeenCalledWith(['DMA118', 'DMA119'], '每月 16 日', { kind: 'daysOfMonthRollForward', days: [16] });
    expect(out).toContain('下一次 2026/12/16');
    expect(await handleBaseDateCommand({ code: 'DMA118', rule: '看心情' }, data, { setManualRule }, '2026-12-16')).toMatch(/認不出/);
  });
});
