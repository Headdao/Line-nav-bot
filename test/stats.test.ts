import { describe, expect, it } from 'vitest';
import { classifyPostback, classifyText, formatStats, parseStatsCommand, statsDates, type DayStats } from '../src/core/stats.js';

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
  });
});
