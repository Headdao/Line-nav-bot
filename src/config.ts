import type { ProductConfig } from './core/types.js';

/** 第一版的保單清單（順序 = 系列顯示順序與重複標的歸屬優先序）。之後改存 Firestore config/app。 */
export const PRODUCTS: ProductConfig[] = [
  { code: 'UA0054', emoji: '🔸' }, // 豐收富利
  { code: 'UA0093', emoji: '📈' }, // 價值大師
  { code: 'UA0078' }, // 鑫動100
  { code: 'UA0053', complete: true }, // 好利成彰
  { code: 'UA0081', complete: true }, // 華利滿載
  { code: 'UA0080', complete: true }, // 金色榮耀
  { code: 'UA0072', complete: true }, // 新滿威利（版面混合一般基金）
];

/** 與比爾範例一致的簡稱。 */
export const NAME_OVERRIDES: Record<string, string> = {
  DMA114: '摩根-豐收富利PLUS',
  DMA115: '摩根-豐收富利PLUS',
  DMA116: '安聯-豐收富利2 主題趨勢 PLUS',
  DMA117: '安聯-豐收富利2 主題趨勢 PLUS',
  DMA118: '中信-豐收富利3 AB雙核心',
  DMA119: '中信-豐收富利3 AB雙核心',
  DMA122: '中信-主動增益',
  DMA123: '中信-主動增益',
  DMA128: '中信-Shiller全球多元',
  DMA129: '中信-Shiller全球多元',
  DMA068: '摩根-豐收富利',
  DMA069: '摩根-豐收富利',
  DMA087: '安聯-豐收富利2 主題趨勢',
  DMA088: '安聯-豐收富利2 主題趨勢',
};

/** 未訂閱者看到的 7 檔精選（以代號表示，月撥現與轉投入會自動合併）。 */
export const FEATURED_CODES = [
  'DMA114', 'DMA115', 'DMA116', 'DMA117', 'DMA118', 'DMA119', 'DMA122', 'DMA123',
  'DMA128', 'DMA129', 'DMA068', 'DMA069', 'DMA087', 'DMA088',
];

/** 舊的總查詢連結；2026-12-15 起速報不再附上（比爾）。 */
export const QUERY_URL = 'https://reurl.cc/qabl4E';
