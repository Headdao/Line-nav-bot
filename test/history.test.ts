import { describe, expect, it } from 'vitest';
import { fillMissing, mergeHistory, mergeHistoryAll, navNumber } from '../src/core/history.js';
import { snapshotWrite } from '../src/job/firestore-store.js';

describe('history', () => {
  it('parses NAV strings, dropping commas and junk', () => {
    expect(navNumber('1,234.5')).toBe(1234.5);
    expect(navNumber('9.94')).toBe(9.94);
    expect(navNumber('--')).toBeUndefined();
    expect(navNumber('')).toBeUndefined();
    expect(navNumber(',')).toBeUndefined();
    expect(navNumber(' , ')).toBeUndefined();
    expect(navNumber('0')).toBeUndefined();
    expect(navNumber('0.00')).toBeUndefined();
    expect(navNumber('-1')).toBeUndefined();
  });

  it('appends a newer date, corrects the same date, ignores repeats', () => {
    const h1 = mergeHistory(undefined, { date: '2026/12/10', nav: '9.94' })!;
    expect(h1).toEqual({ dates: ['2026/12/10'], navs: [9.94] });
    const h2 = mergeHistory(h1, { date: '2026/12/11', nav: '9.90' })!;
    expect(h2).toEqual({ dates: ['2026/12/10', '2026/12/11'], navs: [9.94, 9.9] });
    // 12:15 到 13:30 重試同一筆不必寫
    expect(mergeHistory(h2, { date: '2026/12/11', nav: '9.90' })).toBeUndefined();
    // 官網更正同一天的淨值：覆寫
    expect(mergeHistory(h2, { date: '2026/12/11', nav: '9.91' })).toEqual({ dates: ['2026/12/10', '2026/12/11'], navs: [9.94, 9.91] });
    // 原本的資料不被改動
    expect(h2.navs).toEqual([9.94, 9.9]);
  });

  it('inserts older dates in order (backfill from navs/{date}) and skips bad points', () => {
    const h = { dates: ['2026/12/10', '2026/12/12'], navs: [1, 3] };
    expect(mergeHistory(h, { date: '2026/12/11', nav: '2' })).toEqual({ dates: ['2026/12/10', '2026/12/11', '2026/12/12'], navs: [1, 2, 3] });
    expect(mergeHistory(h, { date: '2026-12-11', nav: '2' })).toBeUndefined();
    expect(mergeHistory(h, { date: '2026/12/11', nav: 'N/A' })).toBeUndefined();
    expect(
      mergeHistoryAll(undefined, [
        { date: '2026/12/12', nav: '3' },
        { date: '2026/12/10', nav: '1' },
      ]),
    ).toEqual({ dates: ['2026/12/10', '2026/12/12'], navs: [1, 3] });
    expect(mergeHistoryAll(h, [{ date: '2026/12/12', nav: '3' }])).toBeUndefined();
  });
});

describe('backfill', () => {
  it('only fills dates history does not have, never reverting a corrected value', () => {
    const h = { dates: ['2026/12/15'], navs: [9.95] }; // 已更正成 9.95
    const fromNavs = [
      { date: '2026/12/14', nav: '9.80' },
      { date: '2026/12/15', nav: '9.90' }, // 更正前的備份
      { date: '2026/12/14', nav: '9.81' }, // 較新的備份蓋過較舊的
    ];
    expect(fillMissing(h, fromNavs)).toEqual({ dates: ['2026/12/14', '2026/12/15'], navs: [9.81, 9.95] });
    expect(fillMissing({ dates: ['2026/12/14', '2026/12/15'], navs: [9.81, 9.95] }, fromNavs)).toBeUndefined();
  });
});

describe('snapshot write', () => {
  it('replaces only the fields it writes, so perf survives a re-run', () => {
    const { data, mergeFields } = snapshotWrite({ DMA001: { date: '2026/12/11', nav: '9' } }, { catalog: {}, lastScanDate: undefined });
    expect(mergeFields).toEqual(['funds', 'catalog']);
    expect(mergeFields).not.toContain('perf');
    expect(data).not.toHaveProperty('lastScanDate');
  });
});
