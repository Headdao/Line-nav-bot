/**
 * PR 1 實測用的純函式：從頁面找連結、摘要頁面結構。不連網，方便測試。
 * 實際抓取在 scripts/fetch-fixtures.ts。
 */
import * as cheerio from 'cheerio';
import iconv from 'iconv-lite';

/** 實測時要找的關鍵字（績效、撥回、基準日、月報、投資帳戶介紹等）。 */
export const KEYWORDS = ['績效', '報酬', '含息', '含撥回', '不含撥回', '撥回', '配息', '基準日', '月報', '投資帳戶介紹', '說明書', '風險等級', 'RR'];

/** 依 meta charset 或 Content-Type 決定解碼方式；moneydj 預設 Big5。 */
export function decodeHtml(buf: Buffer, contentType = ''): { html: string; charset: string } {
  const head = buf.subarray(0, 2048).toString('latin1');
  const m = /charset=["']?([\w-]+)/i.exec(contentType) ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head);
  const charset = (m?.[1] ?? 'big5').toLowerCase();
  const enc = charset === 'utf-8' || charset === 'utf8' ? 'utf8' : charset.includes('big5') || charset === 'ms950' ? 'big5' : charset;
  return { html: iconv.encodingExists(enc) ? iconv.decode(buf, enc) : buf.toString('utf8'), charset };
}

export interface FoundLinks {
  /** 同站、跟這檔代號有關的頁面（a href、iframe/frame src），已轉成絕對網址。 */
  pages: string[];
  /** 所有 PDF 連結（不限網站）。 */
  pdfs: { url: string; text: string }[];
  /** script 裡看起來像資料來源的網址（ajax、json、ashx、asmx、api）。 */
  dataUrls: string[];
}

const abs = (href: string, base: string) => {
  try {
    return new URL(href.trim(), base).toString();
  } catch {
    return undefined;
  }
};

/**
 * 找出下一步要抓的連結。只跟著「同一網站、網址或連結文字含這檔代號，或在 /w/mcp/ 底下」的頁面走，
 * 避免爬到整個網站。
 */
export function findLinks(html: string, baseUrl: string, code: string): FoundLinks {
  const $ = cheerio.load(html);
  const host = new URL(baseUrl).host;
  const pages = new Set<string>();
  const pdfs = new Map<string, string>();
  const codeRe = new RegExp(code, 'i');

  $('a[href], iframe[src], frame[src]').each((_, el) => {
    const raw = $(el).attr('href') ?? $(el).attr('src') ?? '';
    if (!raw || raw.startsWith('#') || /^(javascript|mailto):/i.test(raw)) return;
    const url = abs(raw, baseUrl);
    if (!url) return;
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (/\.pdf(\?|$)/i.test(url)) {
      if (!pdfs.has(url)) pdfs.set(url, text);
      return;
    }
    const u = new URL(url);
    if (u.host !== host) return;
    if (codeRe.test(url) || u.pathname.startsWith('/w/mcp/') || el.tagName === 'iframe' || el.tagName === 'frame') {
      u.hash = '';
      pages.add(u.toString());
    }
  });

  // onclick / window.open 裡的網址也收
  const scripts = $('script')
    .map((_, s) => $(s).html() ?? '')
    .get()
    .join('\n');
  const inline = [...html.matchAll(/(?:window\.open|location(?:\.href)?\s*=)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
  for (const raw of inline) {
    const url = abs(raw, baseUrl);
    if (url && new URL(url).host === host && codeRe.test(url)) pages.add(url);
  }

  const dataUrls = new Set<string>();
  for (const m of scripts.matchAll(/["']([^"'\s]*(?:\.ashx|\.asmx|\.json|\/api\/|ajax)[^"'\s]*)["']/gi)) {
    const url = abs(m[1], baseUrl);
    if (url) dataUrls.add(url);
  }

  return { pages: [...pages], pdfs: [...pdfs].map(([url, text]) => ({ url, text })), dataUrls: [...dataUrls] };
}

export interface PageSummary {
  title: string;
  /** 每個表格的第一列（表頭）文字與列數。 */
  tables: { header: string[]; rows: number }[];
  /** 頁面文字裡出現的關鍵字與次數。 */
  keywords: Record<string, number>;
  /** 頁面有沒有 DataTables、ajax 這類動態載入的跡象。 */
  dynamicHints: string[];
  /** 去掉 script/style 後的文字長度；太短代表資料可能是動態載入。 */
  textLength: number;
}

export function summarizePage(html: string): PageSummary {
  const $ = cheerio.load(html);
  const title = ($('title').first().text() || $('h3').first().text()).trim();
  const tables = $('table')
    .map((_, t) => {
      // 只看最內層的表格，外框排版用的表格略過
      if ($(t).find('table').length) return undefined;
      const first = $(t).find('tr').first();
      const header = first
        .find('th, td')
        .map((_, c) => $(c).text().replace(/\s+/g, ' ').trim())
        .get();
      return { header, rows: $(t).find('tr').length };
    })
    .get()
    .filter((t): t is { header: string[]; rows: number } => !!t && t.rows > 0);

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
  const dynamicHints = ['DataTable', 'dataTable', '$.ajax', '$.get(', '$.post(', 'fetch(', 'XMLHttpRequest', '.ashx', '.asmx', 'getJSON'].filter((h) =>
    scriptText.includes(h),
  );
  return { title, tables, keywords, dynamicHints, textLength: text.trim().length };
}

/** 存檔用的檔名：路徑最後一段加查詢字串，去掉不合法字元。 */
export function fixtureName(url: string): string {
  const u = new URL(url);
  const base = (u.pathname.split('/').filter(Boolean).pop() ?? 'index').replace(/\.\w+$/, '');
  const q = u.search.replace(/^\?/, '').replace(/[^\w.-]+/g, '_');
  return `${base}${q ? `__${q}` : ''}`.slice(0, 120);
}
