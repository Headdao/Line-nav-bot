/**
 * PR 1 實測：在比爾的 Mac 上執行，抓幾檔 DMA 的相關頁面存成 fixture，並產生一份實測報告。
 * 這個 container 連不到 cardif.moneydj.com，所以要在 Mac 上跑。
 *
 * 用法：
 *   npx tsx scripts/fetch-fixtures.ts                 # 預設代號
 *   npx tsx scripts/fetch-fixtures.ts DMA003 DMA112   # 指定代號
 *   npx tsx scripts/fetch-fixtures.ts DMA003 https://life.cardif.com.tw/...   # 另外加起點網址（例如官網的帳戶頁），
 *                                                     # 會當成第一個代號的起點一起抓，頁面上的 PDF 也會下載
 *
 * 輸出：
 *   test/fixtures/probe/{代號}/*.html   每個抓到的頁面（轉成 UTF-8 存檔）
 *   test/fixtures/probe/{代號}/pdf/*.pdf 頁面上找到的 PDF（每檔最多 6 份）
 *   test/fixtures/probe/REPORT.md       實測報告：每頁的表頭、關鍵字、動態載入跡象、PDF 連結
 *   test/fixtures/probe/report.json     同上，機器可讀
 *
 * 跑完把 test/fixtures/probe 整個 commit 上來即可。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE_URL, navUrl, publicNavUrl } from '../src/scraper/fetch.js';
import { decodeHtml, findLinks, fixtureName, summarizePage, type PageSummary } from './probe-lib.js';

// 預設：雙週撥現與轉投入（DMA003／004，介紹 PDF 有註與註下表格）、月撥現／累積／N 級（DMA083／084／127）、美元月撥現（DMA112）
const DEFAULT_CODES = ['DMA003', 'DMA004', 'DMA083', 'DMA084', 'DMA127', 'DMA112'];
const MAX_PAGES_PER_CODE = 40;
const MAX_PDFS_PER_CODE = 6;
const MAX_DEPTH = 2;
const DELAY_MS = 400;
const OUT = join(process.cwd(), 'test/fixtures/probe');
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(url: string): Promise<{ status: number; type: string; buf: Buffer }> {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: '*/*', 'Accept-Language': 'zh-TW,zh;q=0.9', Referer: `${BASE_URL}/main.asp` },
    signal: AbortSignal.timeout(30_000),
    redirect: 'follow',
  });
  return { status: res.status, type: res.headers.get('content-type') ?? '', buf: Buffer.from(await res.arrayBuffer()) };
}

interface PageResult {
  url: string;
  status: number | string;
  file?: string;
  charset?: string;
  summary?: PageSummary;
  depth: number;
}

interface CodeResult {
  code: string;
  pages: PageResult[];
  pdfs: { url: string; text: string; file?: string; bytes?: number; error?: string }[];
  dataUrls: string[];
}

/** 起點：已知的淨值頁、對外淨值頁，以及 /w/mcp/ 底下常見的頁面編號（猜的，404 也記下來）。 */
function seeds(code: string, extra: string[] = []): string[] {
  const guesses = Array.from({ length: 15 }, (_, i) => `${BASE_URL}/w/mcp/mcp${String(i + 1).padStart(2, '0')}.djhtm?a=${code}`);
  return [...extra, navUrl(code), publicNavUrl(code), ...guesses];
}

async function probe(code: string, extra: string[] = []): Promise<CodeResult> {
  const dir = join(OUT, code);
  mkdirSync(join(dir, 'pdf'), { recursive: true });
  const seen = new Set<string>();
  const queue: { url: string; depth: number }[] = seeds(code, extra).map((url) => ({ url, depth: 0 }));
  const result: CodeResult = { code, pages: [], pdfs: [], dataUrls: [] };
  const pdfs = new Map<string, string>();
  const dataUrls = new Set<string>();

  while (queue.length && result.pages.length < MAX_PAGES_PER_CODE) {
    const { url, depth } = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    const page: PageResult = { url, status: '', depth };
    try {
      const { status, type, buf } = await get(url);
      page.status = status;
      if (status === 200 && !/pdf/i.test(type)) {
        const { html, charset } = decodeHtml(buf, type);
        page.charset = charset;
        page.file = `${fixtureName(url)}.html`;
        writeFileSync(join(dir, page.file), html);
        page.summary = summarizePage(html);
        const links = findLinks(html, url, code);
        links.pdfs.forEach((p) => pdfs.has(p.url) || pdfs.set(p.url, p.text));
        links.dataUrls.forEach((d) => dataUrls.add(d));
        if (depth < MAX_DEPTH) for (const next of links.pages) if (!seen.has(next)) queue.push({ url: next, depth: depth + 1 });
      }
    } catch (e) {
      page.status = `錯誤：${(e as Error).message}`;
    }
    result.pages.push(page);
    console.error(`${code} [${page.status}] ${url}`);
    await sleep(DELAY_MS);
  }

  for (const [url, text] of [...pdfs].slice(0, MAX_PDFS_PER_CODE)) {
    const item: CodeResult['pdfs'][number] = { url, text };
    try {
      const { status, buf } = await get(url);
      if (status === 200 && buf.subarray(0, 4).toString() === '%PDF') {
        item.file = `pdf/${fixtureName(url)}.pdf`;
        item.bytes = buf.length;
        writeFileSync(join(dir, item.file), buf);
      } else item.error = `HTTP ${status}，或不是 PDF`;
    } catch (e) {
      item.error = (e as Error).message;
    }
    result.pdfs.push(item);
    console.error(`${code} PDF ${item.file ?? item.error} ${url}`);
    await sleep(DELAY_MS);
  }
  result.pdfs.push(...[...pdfs].slice(MAX_PDFS_PER_CODE).map(([url, text]) => ({ url, text, error: '超過數量上限，未下載' })));
  result.dataUrls = [...dataUrls];
  return result;
}

function report(results: CodeResult[]): string {
  const out: string[] = ['# PR 1 實測報告', '', `產生時間：${new Date().toISOString()}`, ''];
  for (const r of results) {
    out.push(`## ${r.code}`, '');
    out.push('| 狀態 | 深度 | 頁面 | 標題 | 表格（表頭／列數） | 關鍵字 | 動態載入跡象 | 文字長度 |', '|---|---|---|---|---|---|---|---|');
    for (const p of r.pages) {
      const s = p.summary;
      const tables = s?.tables
        .filter((t) => t.rows > 1)
        .slice(0, 6)
        .map((t) => `${t.header.slice(0, 8).join('、')}（${t.rows}）`)
        .join('<br>');
      const kw = s ? Object.entries(s.keywords).map(([k, n]) => `${k}×${n}`).join(' ') : '';
      out.push(
        `| ${p.status} | ${p.depth} | ${p.file ? `[${p.file}](${r.code}/${p.file})` : ''} ${p.url} | ${s?.title ?? ''} | ${tables ?? ''} | ${kw} | ${s?.dynamicHints.join(' ') ?? ''} | ${s?.textLength ?? ''} |`,
      );
    }
    out.push('', '**PDF**', '');
    if (!r.pdfs.length) out.push('- 沒有找到 PDF 連結');
    for (const p of r.pdfs) out.push(`- ${p.text || '（無連結文字）'}：${p.url} ${p.file ? `→ ${p.file}（${p.bytes} bytes）` : `（${p.error}）`}`);
    out.push('', '**script 裡的資料網址**', '');
    if (!r.dataUrls.length) out.push('- 無');
    for (const d of r.dataUrls) out.push(`- ${d}`);
    out.push('');
  }
  return out.join('\n');
}

const extraUrls = process.argv.slice(2).filter((a) => /^https?:\/\//.test(a));
const codes = process.argv.slice(2).filter((a) => /^DMA\d{3}$/i.test(a)).map((a) => a.toUpperCase());
const list = codes.length ? codes : DEFAULT_CODES;
mkdirSync(OUT, { recursive: true });
const results: CodeResult[] = [];
for (const [i, code] of list.entries()) results.push(await probe(code, i === 0 ? extraUrls : []));
writeFileSync(join(OUT, 'report.json'), JSON.stringify(results, null, 2));
writeFileSync(join(OUT, 'REPORT.md'), report(results));
const pages = results.reduce((n, r) => n + r.pages.filter((p) => p.file).length, 0);
const pdfCount = results.reduce((n, r) => n + r.pdfs.filter((p) => p.file).length, 0);
console.error(`\n完成：${list.length} 檔，存了 ${pages} 個頁面、${pdfCount} 份 PDF。報告在 test/fixtures/probe/REPORT.md`);
