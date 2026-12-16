import { describe, expect, it } from 'vitest';
import { evaluateEach } from '../src/job/firestore-store.js';
import { evaluateAlerts, hitsMessage, MAX_HITS, mergeHits, parseThreshold, removeHits, setAlerts, settingOf, type Alert, type AlertHit } from '../src/core/alerts.js';

const below = (threshold: number, extra: Partial<Alert> = {}): Alert => ({ id: 'DMA114:navBelow', type: 'navBelow', code: 'DMA114', threshold, armed: true, ...extra });
const above = (threshold: number, extra: Partial<Alert> = {}): Alert => ({ id: 'DMA114:navAbove', type: 'navAbove', code: 'DMA114', threshold, armed: true, ...extra });
const nav = (n: string, date: string) => ({ DMA114: { nav: n, date } });

/** 依序餵每天的淨值，回傳每天命中幾筆。 */
function run(items: Alert[], days: [string, string][]) {
  const out: number[] = [];
  for (const [n, d] of days) {
    const r = evaluateAlerts(items, nav(n, d));
    items = r.items;
    out.push(r.hits.length);
  }
  return { hits: out, items };
}

describe('price alerts: evaluation', () => {
  it('fires once while NAV stays below, and again only after crossing back above', () => {
    const r = run(
      [below(9.5)],
      [
        ['9.60', '2026/12/01'],
        ['9.48', '2026/12/02'], // 跌破：提醒
        ['9.40', '2026/12/03'], // 繼續跌：不重複
        ['9.50', '2026/12/04'], // 回到等於門檻：還不算跨回
        ['9.30', '2026/12/05'],
        ['9.55', '2026/12/08'], // 跨回：重新啟用
        ['9.49', '2026/12/09'], // 再跌破：再提醒
      ],
    );
    expect(r.hits).toEqual([0, 1, 0, 0, 0, 0, 1]);
    expect(r.items[0]).toMatchObject({ armed: false, lastTriggeredDate: '2026/12/09', checkedDate: '2026/12/09' });
  });

  it('treats equal-to-threshold as a hit, for above and below', () => {
    expect(evaluateAlerts([above(10)], nav('10.00', 'd')).hits).toHaveLength(1);
    expect(evaluateAlerts([below(10)], nav('10.00', 'd')).hits).toHaveLength(1);
    expect(evaluateAlerts([above(10)], nav('9.99', 'd')).hits).toHaveLength(0);
  });

  it('evaluates each NAV date only once (job reruns the same day)', () => {
    const first = evaluateAlerts([below(9.5)], nav('9.40', '2026/12/02'));
    expect(first.hits[0]).toEqual({ id: 'DMA114:navBelow@2026/12/02', alertId: 'DMA114:navBelow', type: 'navBelow', code: 'DMA114', threshold: 9.5, nav: 9.4, navDate: '2026/12/02' });
    const again = evaluateAlerts(first.items, nav('9.40', '2026/12/02'));
    expect(again).toMatchObject({ changed: false, hits: [] });
  });

  it('a new alert already past its threshold fires on the next evaluation', () => {
    expect(evaluateAlerts([below(9.5)], nav('9.00', '2026/12/02')).hits).toHaveLength(1);
  });

  it('skips funds with no NAV, a blank, zero or non-numeric NAV, without marking them checked', () => {
    const r = evaluateAlerts([below(9.5)], {});
    expect(r).toMatchObject({ changed: false, hits: [] });
    for (const bad of ['—', '', '   ', '0', '-1']) expect(evaluateAlerts([below(9.5)], nav(bad, 'd'))).toMatchObject({ changed: false, hits: [] });
  });

  it('reads NAVs with thousands separators', () => {
    const r = evaluateAlerts([above(1000)], nav('1,234.5', 'd'));
    expect(r.hits[0]).toMatchObject({ nav: 1234.5 });
  });
});

describe('price alerts: settings', () => {
  it('keeps armed state when a threshold is saved unchanged, re-arms when it changes, deletes on null', () => {
    const fired = below(9.5, { armed: false, lastTriggeredDate: 'd', checkedDate: 'd' });
    const items = [fired, { ...above(11), code: 'DMA118', id: 'DMA118:navAbove' }];
    const same = setAlerts(items, 'DMA114', { above: null, below: 9.5 });
    expect(same.find((a) => a.code === 'DMA114')).toEqual(fired);
    expect(same.find((a) => a.code === 'DMA118')).toBeTruthy();
    const changed = setAlerts(items, 'DMA114', { above: 10.2, below: 9.4 });
    expect(settingOf(changed, 'DMA114')).toEqual({ above: 10.2, below: 9.4 });
    expect(changed.filter((a) => a.code === 'DMA114').every((a) => a.armed && !a.checkedDate)).toBe(true);
    expect(settingOf(setAlerts(items, 'DMA114', { above: null, below: null }), 'DMA114')).toEqual({ above: null, below: null });
  });

  it('accepts positive numbers with up to 4 decimals only', () => {
    expect(parseThreshold(9.5)).toBe(9.5);
    expect(parseThreshold(10.1234)).toBe(10.1234);
    expect(parseThreshold(null)).toBeNull();
    for (const bad of [0, -1, 10.12345, NaN, Infinity, '9.5', undefined, 1e7]) expect(parseThreshold(bad)).toBeUndefined();
  });
});

describe('price alerts: hits', () => {
  const hit = (id: string): AlertHit => ({ id, alertId: 'a', type: 'navBelow', code: 'DMA114', threshold: 9.5, nav: 9.48, navDate: '2026/12/10' });

  it('merges without duplicates, caps the list, and removes only what was shown', () => {
    expect(mergeHits([hit('a')], [hit('a'), hit('b')]).map((h) => h.id)).toEqual(['a', 'b']);
    const many = Array.from({ length: MAX_HITS + 5 }, (_, i) => hit(String(i)));
    expect(mergeHits([], many)).toHaveLength(MAX_HITS);
    expect(mergeHits([], many)[0].id).toBe('5');
    expect(removeHits([hit('a'), hit('b')], ['a']).map((h) => h.id)).toEqual(['b']);
  });

  it('writes a full sentence with no links', () => {
    const text = hitsMessage([hit('a'), { ...hit('b'), type: 'navAbove', threshold: 10, nav: 10.05 }], () => '摩根-豐收富利PLUS(DMA114/115)');
    expect(text).toContain('摩根-豐收富利PLUS(DMA114/115) 2026/12/10 淨值 9.48，低於你設的 9.5。');
    expect(text).toContain('淨值 10.05，高於你設的 10。');
    expect(text).not.toMatch(/https?:/);
  });
});

describe('price alerts: daily evaluation loop', () => {
  it('keeps going when one person fails, and does not log full user ids', async () => {
    const logs: string[] = [];
    const r = await evaluateEach(
      ['Uaaaa1111', 'Ubbbb2222', 'Ucccc3333'],
      async (id) => {
        if (id === 'Ubbbb2222') throw new Error('contention');
        return 1;
      },
      (m) => logs.push(m),
    );
    expect(r).toEqual({ total: 2, failed: 1 });
    expect(logs[0]).toContain('…2222');
    expect(logs.join('\n')).not.toContain('Ubbbb2222');
  });
});
