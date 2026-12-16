import type { MyGroup } from './types';

/** 代號串：DMA118／119（全形斜線，LIFF 畫面用） */
export function formatCodes(codes: string[]): string {
  if (codes.length <= 1) return codes[0] ?? '';
  return [codes[0], ...codes.slice(1).map((c) => c.replace(/^DMA/, ''))].join('／');
}

/** 開場區要顯示的淨值日期：出現最多次的日期（跟文字速報標題的日期同一個規則），格式 12/12 與年份。 */
export function headlineDate(groups: MyGroup[]): { raw: string; md: string; year: string } | null {
  const count = new Map<string, number>();
  for (const g of groups) for (const r of g.rows) count.set(r.date, (count.get(r.date) ?? 0) + 1);
  const best = [...count.entries()].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0];
  if (!best) return null;
  const [y, m, d] = best.split('/');
  return { raw: best, md: `${Number(m)}/${Number(d)}`, year: y };
}
