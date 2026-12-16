/**
 * 績效頁解析（計畫 PR 2、SPEC §3.1）：/w/mcp/mcp03.djhtm?a=DMAxxx
 *
 * 實測（PR 1，2026/12/16）：純 HTTP、Big5，一張表，表頭是期間，兩列：
 * - 「資產撥回前」= 含撥回（官網附註：含資產撥回投資績效 =（期末淨值 − 期初淨值 + 期間累計撥回）÷ 期初淨值）
 * - 「資產撥回後」= 不含撥回（=（期末淨值 − 期初淨值）÷ 期初淨值）
 * 名稱容易看反，所以依附註的定義對應，不依字面。累積型帳戶兩列數字相同。
 * 沒有資料的期間是「－」，直接略過（不存 0）。頁面沒有資料日期，asOf 由呼叫端用當時的淨值日期。
 */
import * as cheerio from 'cheerio';

export interface PerfTable {
  /** 含撥回，期間 → 百分比（4.61 = 4.61%） */
  withDist: Record<string, number>;
  /** 不含撥回 */
  withoutDist: Record<string, number>;
}

/** 表頭「近一年(%)」→「一年」，「今年以來(%)」→「今年以來」，跟 LIFF、config.perfPeriods 用的名稱一致 */
export function periodName(header: string): string {
  return header.replace(/\s/g, '').replace(/[（(]%[)）]$/, '').replace(/^近/, '');
}

const num = (s: string) => {
  const t = s.replace(/[,\s%]/g, '');
  return /^[+-]?\d+(\.\d+)?$/.test(t) ? Number(t) : undefined;
};

export function parsePerfPage(html: string): PerfTable | undefined {
  const $ = cheerio.load(html);
  const table = $('table')
    .filter((_, t) => $(t).find('tr').first().text().includes('帳戶績效'))
    .first();
  if (!table.length) return undefined;
  const rows = table
    .find('tr')
    .map((_, tr) => [$(tr).find('th,td').map((_, c) => $(c).text().trim()).get()])
    .get() as string[][];
  const [head, ...body] = rows;
  const periods = head.slice(1).map(periodName);
  const pick = (label: RegExp) => {
    const r = body.find((cells) => label.test(cells[0]));
    if (!r) return undefined;
    const out: Record<string, number> = {};
    periods.forEach((p, i) => {
      const v = num(r[i + 1] ?? '');
      if (p && v !== undefined) out[p] = v;
    });
    return out;
  };
  const withDist = pick(/撥回前|^含/);
  const withoutDist = pick(/撥回後|不含/);
  if (!withDist || !withoutDist) return undefined;
  return { withDist, withoutDist };
}
