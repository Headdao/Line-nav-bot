import { describe, expect, it } from 'vitest';
import {
  classifyPostback,
  classifyText,
  formatStats,
  isLiffPage,
  normalizeOtherText,
  OTHER_MAX_KEYS,
  OTHER_OVERFLOW_KEY,
  parseStatsCommand,
  resolveOtherKey,
  statsDates,
  type DayStats,
} from '../src/core/stats.js';

describe('usage stats', () => {
  it('classifies commands', () => {
    expect(classifyText('淨值')).toBe('nav');
    expect(classifyText('訂閱 豐收')).toBe('sub');
    expect(classifyText('取消訂閱 DMA118')).toBe('unsub');
    expect(classifyText('商品 DMA094')).toBe('product');
    expect(classifyText('連結 DMA118')).toBe('link');
    expect(classifyText('我的標的')).toBe('mine');
    expect(classifyText('dma118')).toBe('query');
    expect(classifyText('你好')).toBe('other');
    expect(classifyText('統計 30')).toBeUndefined();
    expect(classifyPostback('sub:DMA128')).toBe('sub');
    expect(classifyPostback('unseries:好利成彰')).toBe('unsub');
    expect(classifyPostback('place:DMA094:金色榮耀')).toBe('place');
    expect(classifyPostback('nav:DMA124')).toBe('query');
  });

  it('parses 統計 days with default 7', () => {
    expect(parseStatsCommand('統計')).toBe(7);
    expect(parseStatsCommand('統計 30')).toBe(30);
    expect(parseStatsCommand('統計 999')).toBe(90);
    expect(parseStatsCommand('淨值')).toBeUndefined();
  });

  it('lists Taipei dates oldest first', () => {
    // 2026-12-14 17:00 UTC = 12/15 01:00 台北
    expect(statsDates(3, new Date('2026-12-14T17:00:00Z'))).toEqual(['2026-12-13', '2026-12-14', '2026-12-15']);
  });

  it('formats totals, today and ranking', () => {
    const d1: DayStats = { counts: { nav: 3, product: 1 }, users: { Uaaaa1111: { nav: 2, product: 1 }, Ubbbb2222: { nav: 1 } }, follows: 2 };
    const d2: DayStats = { counts: { nav: 2, sub: 1 }, users: { Uaaaa1111: { nav: 1, sub: 1 }, Uadmin: { nav: 1 } }, unfollows: 1 };
    const text = formatStats({
      days: 3,
      dates: ['2026-12-13', '2026-12-14', '2026-12-15'],
      docs: [d1, undefined, d2],
      followers: 42,
      topSubs: [{ name: '中信-豐收富利3 AB雙核心(DMA118/119)', count: 5 }],
      names: { Uaaaa1111: '王小明', Uadmin: '比爾' },
      adminUserId: 'Uadmin',
    });
    expect(text).toContain('📊 使用統計（近 3 天）');
    expect(text).toContain('12/13–12/15');
    expect(text).toContain('好友數：42（這段期間 +1）');
    expect(text).toContain('查詢人數：3 人');
    expect(text).toContain('淨值：5 次／3 人');
    expect(text).toContain('今日淨值：2 次／2 人');
    expect(text).toContain('1. 中信-豐收富利3 AB雙核心(DMA118/119)：5 人');
    expect(text).toContain('1. 王小明：淨值 3 次、訂閱 1 次、商品 1 次');
    expect(text).toContain('比爾（你）：淨值 1 次');
    expect(text).toContain('…2222：淨值 1 次');
    expect(text).not.toContain('其他常見輸入');
    expect(text).not.toContain('LIFF 頁面');
  });

  it('normalizes other texts safely (masking 4+ digits, full-width, separated, key chars, reserved keys, length)', () => {
    expect(normalizeOtherText('  貝萊德\n\t趨勢得利  ')).toBe('貝萊德 趨勢得利');
    expect(normalizeOtherText('0912345678')).toBe('#');
    expect(normalizeOtherText('０９１２３４５６７８')).toBe('#');
    expect(normalizeOtherText('A123456789')).toBe('A#');
    expect(normalizeOtherText('A１２３４５６７８９')).toBe('A#');
    expect(normalizeOtherText('電話 0912-345-678')).toBe('電話 #');
    expect(normalizeOtherText('電話 ０９１２－３４５－６７８')).toBe('電話 #');
    expect(normalizeOtherText('0912 345 678')).toBe('#');
    expect(normalizeOtherText('02-2345-6789')).toBe('#');
    expect(normalizeOtherText('0912.345.678')).toBe('#');
    expect(normalizeOtherText('1 2')).toBe('1 2');
    expect(normalizeOtherText('鑫動100 DMA112')).toBe('鑫動100 DMA112');
    expect(normalizeOtherText('a.b/c~d*e[f]')).toBe('a b c d e f');
    expect(normalizeOtherText('__reserved__')).toBe('reserved');
    expect(normalizeOtherText('____')).toBeUndefined();
    expect(normalizeOtherText('...///   ')).toBeUndefined();
    expect(normalizeOtherText('一二三四五六七八九十一二三四五六七八九十超長')).toBe('一二三四五六七八九十一二三四五六七八九十');
  });

  it('caps daily otherTexts keys and buckets overflow into (其他)', () => {
    const keys = Array.from({ length: OTHER_MAX_KEYS }, (_, i) => `字${i}`);
    expect(resolveOtherKey(keys, '字0')).toBe('字0');
    expect(resolveOtherKey(keys, '新字')).toBe(OTHER_OVERFLOW_KEY);
    expect(resolveOtherKey(keys.slice(0, OTHER_MAX_KEYS - 1), '新字')).toBe('新字');
  });

  it('aggregates otherTexts across days and shows top 10', () => {
    const d1: DayStats = {
      counts: { other: 15 },
      users: { U1: { other: 15 } },
      otherTexts: {
        績效: 3,
        排行: 2,
        a: 1,
        b: 1,
        c: 1,
        d: 1,
        e: 1,
        f: 1,
        g: 1,
        h: 1,
        i: 1,
        j: 1,
      },
    };
    const d2: DayStats = { counts: { other: 2 }, users: { U2: { other: 2 } }, otherTexts: { 績效: 2 } };
    const text = formatStats({
      days: 2,
      dates: ['2026-12-18', '2026-12-19'],
      docs: [d1, d2],
      topSubs: [],
      names: { U1: '甲', U2: '乙' },
    });
    expect(text).toContain('其他常見輸入（匿名）');
    expect(text).toContain('1. 績效：5 次');
    expect(text).toContain('2. 排行：2 次');
    const section = text.split('其他常見輸入（匿名）')[1].split('👥 查詢排行')[0].trim().split('\n');
    expect(section).toHaveLength(10);
  });

  it('validates LIFF page whitelist and aggregates page counts/users without altering command totals', () => {
    for (const p of ['mine', 'search', 'focus', 'fund', 'share', 'help']) expect(isLiffPage(p)).toBe(true);
    expect(isLiffPage('rank')).toBe(false);
    expect(isLiffPage(123)).toBe(false);
    expect(isLiffPage('toString')).toBe(false);
    const d1: DayStats = {
      counts: { liff: 1 },
      users: { U1: { liff: 1 } },
      liffPages: { mine: 2, focus: 1 },
      liffPageUsers: { U1: { mine: 2 }, U2: { focus: 1 } },
    };
    const d2: DayStats = {
      counts: { liff: 1 },
      users: { U2: { liff: 1 } },
      liffPages: { mine: 1, fund: 3 },
      liffPageUsers: { U1: { mine: 1, fund: 2 }, U2: { fund: 1 } },
    };
    const text = formatStats({
      days: 2,
      dates: ['2026-12-21', '2026-12-22'],
      docs: [d1, d2],
      topSubs: [],
      names: { U1: '甲', U2: '乙' },
    });
    expect(text).toContain('查詢人數：2 人');
    expect(text).toContain('LIFF 開啟：2 次／2 人');
    expect(text).toContain('LIFF 頁面（次數／人數）\n我的標的：3 次／1 人\n聚焦標的：1 次／1 人\n單檔頁：3 次／2 人');
    expect(text).not.toContain('搜尋訂閱：');
    expect(text).toContain('1. 甲：LIFF 開啟 1 次');
  });

  it('sums successful card shares across days with distinct people, and omits the line without data', () => {
    const report = (docs: (DayStats | undefined)[]) =>
      formatStats({ days: 2, dates: ['2027-01-01', '2027-01-02'], docs, topSubs: [], names: {} });
    const text = report([
      { shareSent: 2, shareSentUsers: { U1: 2 } },
      { shareSent: 2, shareSentUsers: { U1: 1, U2: 1 } },
    ]);
    expect(text).toContain('圖卡成功傳送：4 次／2 人');
    expect(text).toContain('查詢人數：0 人');
    expect(report([undefined, { liffPages: { share: 1 } }])).not.toContain('圖卡成功傳送');
  });
});
