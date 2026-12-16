/**
 * PR 1 實測用的純函式：從頁面找連結、摘要頁面結構。不連網，方便測試。
 * 實際抓取在 scripts/fetch-fixtures.ts。
 */
import { createHash } from 'node:crypto';
import * as cheerio from 'cheerio';
import iconv from 'iconv-lite';

/** 實測時要找的關鍵字（績效、撥回、基準日、月報、投資帳戶介紹等）。 */
export const KEYWORDS = ['績效', '報酬', '含息', '含撥回', '不含撥回', '撥回', '配息', '基準日', '月報', '投資帳戶介紹', '說明書', '風險等級', 'RR'];

/** 只有這些 Content-Type 當成頁面解析；其他（圖片、Excel、壓縮檔）只記類型和大小。 */
export const isTextType = (type: string) => !type || /^(text\/|application\/(xhtml|xml|json|javascript))/i.test(type);

export type CharsetSource = 'header' | 'meta' | 'utf8-valid' | 'default';

/**
 * 決定解碼方式：先看 Content-Type，再看前 8KB 的 meta charset；
 * 都沒有時，內容是合法 UTF-8 就用 UTF-8，否則用 moneydj 的預設 Big5。
 */
export function decodeHtml(buf: Buffer, contentType = ''): { html: string; charset: string; charsetSource: CharsetSource } {
  const head = buf.subarray(0, 8192).toString('latin1');
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  const fromMeta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  let charset: string;
  let charsetSource: CharsetSource;
  if (fromHeader) [charset, charsetSource] = [fromHeader, 'header'];
  else if (fromMeta) [charset, charsetSource] = [fromMeta, 'meta'];
  else if (isValidUtf8(buf)) [charset, charsetSource] = ['utf-8', 'utf8-valid'];
  else [charset, charsetSource] = ['big5', 'default'];
  charset = charset.toLowerCase();
  const enc = charset === 'utf-8' || charset === 'utf8' ? 'utf8' : charset.includes('big5') || charset === 'ms950' ? 'big5' : charset;
  return { html: iconv.encodingExists(enc) ? iconv.decode(buf, enc) : buf.toString('utf8'), charset, charsetSource };
}

function isValidUtf8(buf: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

export interface FoundLinks {
  /** 同站、跟這檔代號有關的頁面（a href、iframe/frame src、window.open），已轉成絕對網址。 */
  pages: string[];
  /** 所有 PDF 連結（不限網站，含 window.open 裡的）。 */
  pdfs: { url: string; text: string }[];
  /** script 裡看起來像資料來源的網址（.ashx、.asmx、.json、/api/、djjson、路徑裡的 ajax）。 */
  dataUrls: string[];
}

const abs = (href: string, base: string) => {
  try {
    return new URL(href.trim(), base).toString();
  } catch {
    return undefined;
  }
};

const isPdf = (url: string) => /\.pdf(\?|#|$)/i.test(url);

/** 網址裡有其他 DMA 代號（不是這一檔）就不跟。 */
const otherCode = (url: string, code: string) => [...url.matchAll(/DMA\d+/gi)].some((m) => m[0].toUpperCase() !== code.toUpperCase());

/**
 * 找出下一步要抓的連結。只跟著「同一網站、網址含這檔代號，或在 /w/mcp/ 底下、或是 iframe／frame」的頁面走，
 * 網址帶其他代號的一律略過，避免爬到整個網站。
 */
export function findLinks(html: string, baseUrl: string, code: string): FoundLinks {
  const $ = cheerio.load(html);
  const host = new URL(baseUrl).host;
  const pages = new Set<string>();
  const pdfs = new Map<string, string>();
  const codeRe = new RegExp(code, 'i');

  const consider = (raw: string, text: string, isFrame: boolean) => {
    if (!raw || raw.startsWith('#') || /^(javascript|mailto):/i.test(raw)) return;
    const url = abs(raw, baseUrl);
    if (!url) return;
    if (isPdf(url)) {
      if (!pdfs.has(url)) pdfs.set(url, text);
      return;
    }
    const u = new URL(url);
    if (u.host !== host || otherCode(url, code)) return;
    if (codeRe.test(url) || u.pathname.startsWith('/w/mcp/') || isFrame) {
      u.hash = '';
      pages.add(u.toString());
    }
  };

  $('a[href], iframe[src], frame[src]').each((_, el) => {
    consider($(el).attr('href') ?? $(el).attr('src') ?? '', $(el).text().replace(/\s+/g, ' ').trim(), el.tagName === 'iframe' || el.tagName === 'frame');
  });

  // onclick、script 裡的 window.open／location = 也收；PDF 不限網站
  for (const m of html.matchAll(/(?:window\.open|location(?:\.href)?\s*=)\s*\(?\s*["']([^"']+)["']/g)) {
    const url = abs(m[1], baseUrl);
    if (!url) continue;
    if (isPdf(url)) consider(m[1], '', false);
    else if (new URL(url).host === host && codeRe.test(url)) consider(m[1], '', false);
  }

  const scripts = $('script')
    .map((_, s) => $(s).html() ?? '')
    .get()
    .join('\n');
  const dataUrls = new Set<string>();
  for (const m of scripts.matchAll(/["']([^"'\s]+)["']/g)) {
    const raw = m[1];
    if (!/(\.ashx|\.asmx|\.json|\/api\/|djjson|\/ajax\/|[/?]ajax[\w-]*\.)/i.test(raw)) continue;
    if (/\.(gif|png|jpe?g|css|svg)(\?|$)/i.test(raw) || /ajax\.googleapis\.com/i.test(raw)) continue;
    const url = abs(raw, baseUrl);
    if (url) dataUrls.add(url);
  }

  return { pages: [...pages], pdfs: [...pdfs].map(([url, text]) => ({ url, text })), dataUrls: [...dataUrls] };
}

export interface TableSummary {
  /** 表頭各列：有 thead 時取 thead 的每一列（雙層表頭會有兩列），否則取第一列。 */
  header: string[][];
  rows: number;
  /** 表格裡出現的最早、最晚日期（YYYY/MM/DD），用來看淨值歷史列夠不夠回推基準日。 */
  dateRange?: { from: string; to: string; count: number };
}

export interface PageSummary {
  title: string;
  tables: TableSummary[];
  /** 頁面文字裡出現的關鍵字與次數（子字串也算，例如「不含撥回」也算一次「含撥回」）。 */
  keywords: Record<string, number>;
  /** 頁面有沒有 DataTables、ajax 這類動態載入的跡象。 */
  dynamicHints: string[];
  /** 去掉 script/style 後的文字長度；太短代表資料可能是動態載入。 */
  textLength: number;
}

const cellTexts = ($: cheerio.CheerioAPI, tr: Parameters<cheerio.CheerioAPI>[0]) =>
  $(tr)
    .find('th, td')
    .map((_, c) => $(c).text().replace(/\s+/g, ' ').trim())
    .get();

export function summarizePage(html: string): PageSummary {
  const $ = cheerio.load(html);
  const title = ($('title').first().text() || $('h3').first().text()).trim();
  const tables: TableSummary[] = [];
  $('table').each((_, t) => {
    // 只看最內層的表格，外框排版用的表格略過
    if ($(t).find('table').length) return;
    const rows = $(t).find('tr').length;
    if (!rows) return;
    const headRows = $(t).find('thead tr');
    const header = headRows.length ? headRows.map((_, tr) => [cellTexts($, tr)]).get() : [cellTexts($, $(t).find('tr').first())];
    // 逐格找日期（整張表的文字會黏在一起，例如「2026/12/109.9」）
    const dates = $(t)
      .find('th, td')
      .map((_, c) => /^\s*(\d{4}\/\d{2}\/\d{2})\s*$/.exec($(c).text())?.[1])
      .get()
      .filter(Boolean)
      .sort() as string[];
    tables.push({ header, rows, ...(dates.length ? { dateRange: { from: dates[0], to: dates.at(-1)!, count: new Set(dates).size } } : {}) });
  });

  const scriptText = $('script')
    .map((_, s) => ($(s).attr('src') ?? '') + '\n' + ($(s).html() ?? ''))
    .get()
    .join('\n');
  $('script, style').remove();
  const text = $('body').text().replace(/\s+/g, ' ');
  const keywords: Record<string, number> = {};
  for (const k of KEYWORDS) {
    const n = text.split(k).length - 1;
    if (n) keywords[k] = n;
  }
  const dynamicHints = ['DataTable', 'dataTable', '$.ajax', '$.get(', '$.post(', 'fetch(', 'XMLHttpRequest', '.ashx', '.asmx', 'getJSON', 'djjson'].filter((h) =>
    scriptText.includes(h),
  );
  return { title, tables, keywords, dynamicHints, textLength: text.trim().length };
}

/** 存檔用的檔名：路徑最後一段加查詢字串，去掉不合法字元；最後加網址的短雜湊，不同網址不會撞名。 */
export function fixtureName(url: string): string {
  const u = new URL(url);
  const base = (u.pathname.split('/').filter(Boolean).pop() ?? 'index').replace(/\.\w+$/, '');
  const q = u.search.replace(/^\?/, '').replace(/[^\w.-]+/g, '_');
  const hash = createHash('sha1').update(url).digest('hex').slice(0, 6);
  return `${`${base}${q ? `__${q}` : ''}`.slice(0, 100)}__${hash}`;
}

/** Markdown 表格儲存格：跳脫 |、換行改空白。 */
export const mdCell = (s: unknown) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s*[\r\n]+\s*/g, ' ');

/** 解析命令列：代號（DMA 加數字，不足三位補零）與起點網址；其他參數視為錯誤。 */
export function parseArgs(argv: string[]): { codes: string[]; urls: string[]; unknown: string[] } {
  const codes: string[] = [];
  const urls: string[] = [];
  const unknown: string[] = [];
  for (const a of argv) {
    const m = /^DMA(\d+)$/i.exec(a);
    if (m) codes.push(`DMA${m[1].padStart(3, '0')}`);
    else if (/^https?:\/\/\S+$/i.test(a)) urls.push(a);
    else unknown.push(a);
  }
  return { codes, urls, unknown };
}
