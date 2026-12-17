import type { FundLabel, Spice } from './types';

/** 特色徽章固定 8 個，順序同後端 BADGES（LIFF-DESIGN §5.7）；標示只帶亮的，灰的靠這份補上 */
export const BADGES = ['台股', '全球股票', '股債平衡', 'ETF 組合', '基金組合', '風控機制', '加碼撥回', '美元計價'];

export const SPICES: Spice[] = ['不辣', '小辣', '中辣', '大辣'];

/** 辣度幾格（不辣 1、大辣 4）；沒有波動資料時 0 */
export const spiceLevel = (s: Spice | undefined) => (s ? SPICES.indexOf(s) + 1 : 0);

/** 篩選條件放在網址：?b=台股,ETF 組合&s=中辣，從單檔頁返回時還在 */
export interface FocusFilter {
  badges: string[];
  spice: Spice | null;
}

export function readFilter(params: URLSearchParams, known: string[]): FocusFilter {
  const badges = (params.get('b') ?? '')
    .split(',')
    .map((b) => b.trim())
    .filter((b) => known.includes(b));
  const s = params.get('s');
  return { badges: [...new Set(badges)], spice: SPICES.includes(s as Spice) ? (s as Spice) : null };
}

export function filterParams(f: FocusFilter): Record<string, string> {
  const out: Record<string, string> = {};
  if (f.badges.length) out.b = f.badges.join(',');
  if (f.spice) out.s = f.spice;
  return out;
}

/** 徽章要全部都有（AND），辣度要同一級 */
export function filterLabels(labels: FundLabel[], f: FocusFilter): FundLabel[] {
  return labels.filter((l) => f.badges.every((b) => l.badges.includes(b)) && (!f.spice || l.spice === f.spice));
}

/** 一年波動的區間說明，例如「10–18%」「7% 以下」「18% 以上」 */
export function spiceRange(levels: { spice: Spice; max: number | null }[], s: Spice): string {
  const i = levels.findIndex((l) => l.spice === s);
  if (i < 0) return '';
  const lo = i > 0 ? levels[i - 1].max : null;
  const hi = levels[i].max;
  if (lo == null && hi != null) return `${hi}% 以下`;
  if (hi == null && lo != null) return `${lo}% 以上`;
  return `${lo}–${hi}%`;
}

/** 產地：幣別計價加 RR */
export const originText = (l: FundLabel) => [l.currency ? `${l.currency}計價` : '', l.rr ?? ''].filter(Boolean).join('・') || '—';
