import { parseProductList, PRODUCT_LIST_URL } from '../core/changes.js';
import iconv from 'iconv-lite';
import type { NavPoint, ProductPage } from '../core/types.js';
import { pageExcerpt, parseNavPage, parseProductPage } from './parse.js';
import { parsePerfPage } from './perf.js';
import { parseDistPage } from './dist.js';
import type { PerfDistPages } from '../core/perf.js';
import { parseBasicPage, type BasicPage } from './basic.js';
import { extractPdfItems, parseProfileItems, type ParsedProfilePdf } from './profile-pdf.js';
import { parseMonthlyItems, type ParsedMonthly } from './monthly-pdf.js';

export const BASE_URL = 'https://cardif.moneydj.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const productUrl = (ua: string) => `${BASE_URL}/w/prodinfo/productlistinfo2.djhtm?a=${ua.toLowerCase()}`;
export const navUrl = (dma: string) => `${BASE_URL}/w/mcp/mcp02.djhtm?a=${dma}`;
/** 給使用者看的完整頁面（含外框）。網址格式比照保單頁推得，尚待實測。 */
export const publicNavUrl = (dma: string) => `${BASE_URL}/main.asp?sUrl=$W$MCP$MCP02]DJHTM{A}${dma}`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 被官網的「安全驗證」頁擋下（要求回答算式證明不是機器人）。2026/12/30 12:15 保單頁 26 張全部換成這一頁（HTTP 200）。
 * 不自動答題繞過，只放慢並停手，等下一輪排程再試。
 */
export class BotCheckError extends Error {
  constructor() {
    super('被官網的安全驗證擋下（要求證明不是機器人），這一輪沒有抓完');
  }
}

/** 官網每兩次請求至少間隔這麼久：原本保單頁 26 張同時抓，可能因此被當成機器人 */
export const REQUEST_GAP_MS = 300;
/** 被擋後這段時間內不再打官網；排程每 15 分鐘一輪，下一輪會重新試 */
const BLOCK_MS = 10 * 60_000;
let nextSlot = 0;
let blockedUntil = 0;

/** 排隊等到可以發下一個請求；被擋期間直接丟錯，不再打官網。 */
async function waitTurn(): Promise<void> {
  const now = Date.now();
  if (now < blockedUntil) throw new BotCheckError();
  const at = Math.max(now, nextSlot);
  nextSlot = at + REQUEST_GAP_MS;
  if (at > now) await sleep(at - now);
  if (Date.now() < blockedUntil) throw new BotCheckError();
}

/** 官網資料頁是 Big5，安全驗證頁是 UTF-8：依頁面 meta 宣告的編碼解碼。 */
export function decodePage(buf: Buffer): string {
  return iconv.decode(buf, /<meta[^>]*charset=["']?utf-8/i.test(buf.subarray(0, 2048).toString('latin1')) ? 'utf8' : 'big5');
}

export const isBotCheckPage = (html: string) => html.includes('安全驗證') && html.includes('不是機器人');

/** 取得官網頁面；所有頁面共用同一個請求間隔。失敗時重試，被安全驗證擋下則不重試。 */
export async function fetchPage(url: string, retries = 2): Promise<string> {
  let lastErr: unknown;
  for (let i = 0; i <= retries; i++) {
    await waitTurn();
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'zh-TW,zh;q=0.9', Referer: `${BASE_URL}/main.asp` },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      const html = decodePage(Buffer.from(await res.arrayBuffer()));
      if (isBotCheckPage(html)) {
        blockedUntil = Date.now() + BLOCK_MS;
        throw new BotCheckError();
      }
      return html;
    } catch (e) {
      if (e instanceof BotCheckError) throw e;
      lastErr = e;
      await sleep(1000 * (i + 1));
    }
  }
  throw lastErr;
}

export async function fetchProduct(ua: string): Promise<ProductPage> {
  const html = await fetchPage(productUrl(ua));
  const page = parseProductPage(ua, html);
  return page.funds.length || page.others ? page : { ...page, excerpt: pageExcerpt(html) };
}

/**
 * 淨值頁的自訂區間（SPEC-v2 §3.14.1）：起日 2000-1-1 會回傳成立以來每一天。日期格式 YYYY-M-D。
 * to 用 YYYY-MM-DD 或 YYYY/MM/DD 皆可。
 */
export const navRangeUrl = (dma: string, to: string) => {
  const [y, m, d] = to.split(/[-/]/).map(Number);
  return `${BASE_URL}/w/mcp/mcp02_${dma}_0_2000-1-1_${y}-${m}-${d}.djhtm`;
};

/** 成立以來每日淨值，由新到舊。這裡不重試（moneydj 連續請求會回 404，由呼叫端放慢、重試）。 */
export async function fetchNavRange(dma: string, to: string): Promise<NavPoint[]> {
  return parseNavPage(await fetchPage(navRangeUrl(dma, to), 0));
}

/** 資產撥回公告頁（成立以來全部撥回）；頁面不對回傳 undefined。這裡不重試。 */
export async function fetchDistPage(dma: string) {
  return parseDistPage(await fetchPage(distUrl(dma), 0));
}

export async function fetchNav(dma: string): Promise<NavPoint | undefined> {
  return parseNavPage(await fetchPage(navUrl(dma)))[0];
}

/**
 * 以有限併發抓多檔淨值。回傳成功的結果與失敗的代號（供斷點補抓）。
 */
export async function fetchNavs(
  codes: string[],
  { concurrency = 4, delayMs = 200 } = {},
): Promise<{ navs: Record<string, NavPoint>; failed: string[] }> {
  const navs: Record<string, NavPoint> = {};
  const failed: string[] = [];
  const queue = [...codes];
  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      for (let code = queue.shift(); code; code = queue.shift()) {
        try {
          const p = await fetchNav(code);
          if (p) navs[code] = p;
          else {
            failed.push(code);
            console.warn(`${code} 淨值頁讀不到淨值表`);
          }
        } catch (e) {
          failed.push(code);
          if (e instanceof BotCheckError) {
            // 其他檔也抓不到，不用再試；已抓到的照樣存，剩下的下一輪補抓
            const rest = queue.splice(0);
            failed.push(...rest);
            console.warn(`${code} ${e.message}，其餘 ${rest.length} 檔不再嘗試`);
            break;
          }
          // 原因寫進 log（逾時、HTTP 狀態），之後查得到（DMA125 事件，2026/12/17）
          const err = e as Error & { cause?: unknown };
          // Node fetch 連線重設、TLS、DNS 錯誤時 message 只有 fetch failed，真正原因在 cause
          const cause = err.cause instanceof Error ? err.cause.message : err.cause ? String(err.cause) : '';
          console.warn(`${code} 淨值抓取失敗：${err.message}${cause ? `（${cause}）` : ''}`);
        }
        await sleep(delayMs);
      }
    }),
  );
  return { navs, failed };
}

/** 官網「投資型商品專區」的商品名稱清單（UTF-8 頁面）。 */
export async function fetchProductList(): Promise<string[]> {
  const res = await fetch(PRODUCT_LIST_URL, {
    headers: { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'zh-TW,zh;q=0.9' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${PRODUCT_LIST_URL}`);
  const names = parseProductList(await res.text());
  if (!names.length) throw new Error('商品清單是空的，頁面可能改版');
  return names;
}

export const perfUrl = (dma: string) => `${BASE_URL}/w/mcp/mcp03.djhtm?a=${dma}`;
export const distUrl = (dma: string) => `${BASE_URL}/w/mcp/mcp04.djhtm?a=${dma}`;

/**
 * 一檔的績效頁和撥回公告（計畫 PR 3b）。頁面不對時該項為 undefined（呼叫端沿用舊值）；
 * 連線失敗丟出例外。
 */
export async function fetchPerfDist(dma: string): Promise<PerfDistPages> {
  const perf = parsePerfPage(await fetchPage(perfUrl(dma)));
  await sleep(150);
  // 撥回頁連線失敗不影響已抓到的績效：dist 為 undefined，buildPerf 會沿用舊的撥回
  let dist: PerfDistPages['dist'];
  try {
    dist = parseDistPage(await fetchPage(distUrl(dma)));
  } catch {
    dist = undefined;
  }
  return { perf, dist };
}

// ── 帳戶基本資料與投資帳戶介紹 PDF（計畫 PR 10） ──

export const basicUrl = (dma: string) => `${BASE_URL}/w/mcp/mcp01.djhtm?a=${dma}`;

export async function fetchBasic(dma: string): Promise<BasicPage | undefined> {
  return parseBasicPage(await fetchPage(basicUrl(dma)));
}

/** 投資帳戶介紹 PDF 只從官網這兩個網域下載 */
const PDF_HOSTS = new Set(['life.cardif.com.tw', 'cardif.moneydj.com']);

/** 下載 PDF（短網址會轉到 /documents/…pdf）；不是 PDF、超過 10 MB 都當失敗。 */
export async function fetchPdf(url: string, retries = 2): Promise<Uint8Array> {
  if (!PDF_HOSTS.has(new URL(url).hostname)) throw new Error(`不是官網網址：${url}`);
  let lastErr: unknown;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, {
        // 跟瀏覽器從官網頁面點進去一樣帶語系與來源頁；官網擋的是雲端機房 IP 時這些都沒用，要改在 Mac 跑（scripts/profiles-local.ts）
        headers: {
          'User-Agent': UA,
          Accept: 'application/pdf,text/html;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-TW,zh;q=0.9',
          Referer: 'https://life.cardif.com.tw/zh-TW/a211',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        // 403 是被官網擋下，重試也一樣，直接放棄省時間
        if (res.status === 403) throw new HttpError(res.status, url);
        throw new Error(`HTTP ${res.status} ${url}`);
      }
      if (!PDF_HOSTS.has(new URL(res.url || url).hostname)) throw new Error(`轉到官網以外的網址：${res.url}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.length > 10 * 1024 * 1024) throw new Error(`PDF 太大（${buf.length} bytes）`);
      if (String.fromCharCode(...buf.slice(0, 5)) !== '%PDF-') throw new Error(`不是 PDF：${url}`);
      return buf;
    } catch (e) {
      lastErr = e;
      if (e instanceof HttpError && e.status === 403) break;
      await sleep(1000 * (i + 1));
    }
  }
  throw lastErr;
}

/** HTTP 錯誤（帶狀態碼，呼叫端用來分辨「被官網擋」） */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    url: string,
  ) {
    super(`HTTP ${status} ${url}`);
  }
}

/** PDF → 解析結果；不是投資帳戶介紹（找不到 DMA 代號）時回 undefined */
export async function parseProfilePdf(bytes: Uint8Array): Promise<ParsedProfilePdf | undefined> {
  return parseProfileItems(await extractPdfItems(bytes));
}

/** 帳戶月報 PDF → 解析結果；不是月報（找不到資料日期）時回 undefined */
export async function parseMonthlyPdf(bytes: Uint8Array): Promise<ParsedMonthly | undefined> {
  return parseMonthlyItems(await extractPdfItems(bytes));
}
