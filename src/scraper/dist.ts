/**
 * 資產撥回公告解析（計畫 PR 2、SPEC §3.1）：/w/mcp/mcp04.djhtm?a=DMAxxx
 *
 * 實測（PR 1，2026/12/16）：純 HTTP、Big5。上方一張基本表（撥回方式、頻率），下方是歷次撥回，由新到舊。
 * - 淨值欄名有兩種：較新的帳戶是「資產撥回基準日淨值」，較舊的（例如 DMA003／004）是「資產撥回日淨值」。
 *   官網的年化撥回率也是用這一欄算的，所以記下是哪一種（navBasis），畫面照實標示。
 * - 金額欄名帶幣別，例如「每單位資產撥回金額(美元)」。
 * - 轉投入多三欄（再投資日、再投資日淨值、新增單位數），用不到。
 * - 累積型（例如 DMA084）撥回方式、頻率都是「無」，沒有任何紀錄。
 * 欄位一律依表頭文字定位。
 */
import * as cheerio from 'cheerio';

export interface DistRecord {
  baseDate: string;
  /** 資產撥回日（基準日的下一個評價日）。官網績效頁照這一天把撥回算進區間；欄位不在時 undefined */
  payDate?: string;
  /** 每單位撥回金額 */
  amount: number;
  /** 官網表上的淨值（見 navBasis）；沒有時 undefined */
  nav?: number;
  /** 官網的年化撥回率（百分比，例如 11 = 11%）；只供對照，畫面用自己算的當次撥回率 */
  annualRate?: number;
}

export interface DistPage {
  /** 例如「現金收益 - 將資產撥回金額以現金分配」；累積型是「無」 */
  method?: string;
  /** 例如「月」「雙週」；累積型是「無」 */
  frequency?: string;
  /** 金額幣別，例如「美元」「新台幣」 */
  currency?: string;
  /** 表上淨值是基準日（baseDate）還是撥回日（payDate）的淨值 */
  navBasis?: 'baseDate' | 'payDate';
  /** 由新到舊 */
  records: DistRecord[];
}

const num = (s: string) => {
  const t = s.replace(/[,\s%]/g, '');
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : undefined;
};
const clean = (s: string) => s.replace(/\s+/g, '');

/** 2026/6/9 → 2026/06/09；不是日期回傳 undefined */
export function normDate(s: string | undefined): string | undefined {
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s ?? '');
  return m ? `${m[1]}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}` : undefined;
}

/**
 * 頁面不對（維護頁、殘缺 HTML：沒有撥回方式／頻率的基本表，也沒有撥回紀錄表）回傳 undefined，
 * 呼叫端沿用舊值；正常的累積型頁面有基本表（方式、頻率是「無」），回傳 records: []。
 */
export function parseDistPage(html: string): DistPage | undefined {
  const $ = cheerio.load(html);
  const out: DistPage = { records: [] };

  // 基本表：兩欄的「標題｜內容」
  $('tr').each((_, tr) => {
    const c = $(tr).find('th,td').map((_, x) => $(x).text().trim()).get();
    if (c.length !== 2) return;
    if (clean(c[0]) === '資產撥回方式') out.method = c[1];
    if (clean(c[0]) === '資產撥回頻率') out.frequency = c[1];
  });

  const table = $('table')
    .filter((_, t) => clean($(t).find('tr').first().text()).startsWith('資產撥回基準日'))
    .first();
  const hasBasics = out.method !== undefined || out.frequency !== undefined;
  if (!table.length) return hasBasics ? out : undefined;
  const rows = table
    .find('tr')
    .map((_, tr) => [$(tr).find('th,td').map((_, c) => clean($(c).text())).get()])
    .get() as string[][];
  const [head, ...body] = rows;
  const col = (re: RegExp) => head.findIndex((h) => re.test(h));
  const iDate = col(/^資產撥回基準日$/);
  const iAmount = col(/^每單位資產撥回金額/);
  const iNav = col(/^資產撥回(基準)?日淨值$/);
  const iPay = col(/^資產撥回日$/);
  const iRate = col(/^年化資產撥回率$/);
  if (iDate < 0 || iAmount < 0) return hasBasics ? out : undefined;
  out.currency = /[（(](.+?)[)）]/.exec(head[iAmount])?.[1];
  if (iNav >= 0) out.navBasis = head[iNav].includes('基準日') ? 'baseDate' : 'payDate';

  for (const r of body) {
    const date = normDate(r[iDate]);
    const amount = num(r[iAmount] ?? '');
    // 0 保留（有門檻的帳戶某月不撥回可能寫 0）；負數不合理，略過
    if (!date || amount === undefined || amount < 0) continue;
    const rec: DistRecord = { baseDate: date, amount };
    const pay = iPay >= 0 ? normDate(r[iPay]) : undefined;
    if (pay) rec.payDate = pay;
    const nav = iNav >= 0 ? num(r[iNav] ?? '') : undefined;
    if (nav !== undefined && nav > 0) rec.nav = nav;
    const rate = iRate >= 0 ? num(r[iRate] ?? '') : undefined;
    if (rate !== undefined) rec.annualRate = rate;
    out.records.push(rec);
  }
  // 保險起見依日期排序（新到舊）
  out.records.sort((a, b) => b.baseDate.localeCompare(a.baseDate));
  return out;
}
