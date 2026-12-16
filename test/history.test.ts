import { describe, expect, it } from 'vitest';
import { mergeHistory, mergeHistoryAll, navNumber } from '../src/core/history.js';
import { snapshotWrite } from '../src/job/firestore-store.js';

describe('history', () => {
  it('parses NAV strings, dropping commas and junk', () => {
    expect(navNumber('1,234.5')).toBe(1234.5);
    expect(navNumber('9.94')).toBe(9.94);
    expect(navNumber('--')).toBeUndefined();
    expect(navNumber('')).toBeUndefined();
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

describe('snapshot write', () => {
  it('replaces only the fields it writes, so perf survives a re-run', () => {
    const { data, mergeFields } = snapshotWrite({ DMA001: { date: '2026/12/11', nav: '9' } }, { catalog: {}, lastScanDate: undefined });
    expect(mergeFields).toEqual(['funds', 'catalog']);
    expect(mergeFields).not.toContain('perf');
    expect(data).not.toHaveProperty('lastScanDate');
  });
});
