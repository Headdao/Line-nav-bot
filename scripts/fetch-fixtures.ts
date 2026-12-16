/**
 * PR 1 實測：在比爾的 Mac 上執行，抓幾檔 DMA 的相關頁面存成 fixture，並產生一份實測報告。
 * 這個 container 連不到 cardif.moneydj.com，所以要在 Mac 上跑。
 *
 * 用法：
 *   npm run probe                                  # 預設代號
 *   npm run probe -- DMA003 DMA112                 # 指定代號（DMA3 會自動補成 DMA003）
 *   npm run probe -- DMA003 https://life.cardif.com.tw/...
 *                                                  # 另外加起點網址（例如官網的帳戶頁），當成第一個代號的起點一起抓
 *
 * 輸出（每次執行先清掉舊的 test/fixtures/probe）：
 *   test/fixtures/probe/{代號}/*.html   抓到的文字頁面（轉成 UTF-8 存檔）
 *   test/fixtures/probe/_pdf/*.pdf      頁面上找到的 PDF，依網址去重，全部最多 MAX_PDFS 份
 *   test/fixtures/probe/REPORT.md       實測報告
 *   test/fixtures/probe/report.json     同上，機器可讀
 *
 * test/ 和 scripts/ 不會進 Cloud Run 映像檔（見 .dockerignore、.gcloudignore）。
 */
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE_URL, navUrl, publicNavUrl } from '../src/scraper/fetch.js';
import { decodeHtml, findLinks, fixtureName, isTextType, mdCell, parseArgs, summarizePage, type PageSummary } from './probe-lib.js';

// 預設涵蓋：雙週撥現與轉投入（DMA003／004，投資帳戶介紹 PDF 有註和註下表格）、
// 月撥現／累積／N 級（DMA083／084／127）、美元月撥現（DMA112）。
// 目前看到的法巴類全委只有雙週和月撥；若發現季撥或年撥的帳戶，用參數另外加一檔，看淨值歷史列夠不夠長。
const DEFAULT_CODES = ['DMA003', 'DMA004', 'DMA083', 'DMA084', 'DMA127', 'DMA112'];
/** 每檔最多存幾個成功（200）的頁面；404 等失敗頁面不算。 */
const MAX_PAGES_PER_CODE = 40;
/** 每檔最多發幾次請求（含失敗），避免一直撞 404。 */
const MAX_REQUESTS_PER_CODE = 80;
/** 全部最多下載幾份 PDF（依網址去重）。其餘只列在報告裡。 */
const MAX_PDFS = 8;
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
  type?: string;
  bytes?: number;
  file?: string;
  charset?: string;
  charsetSource?: string;
  summary?: PageSummary;
  depth: number;
}

interface CodeResult {
  code: string;
  pages: PageResult[];
  /** 這檔頁面上找到的 PDF 網址（下載結果在全域 pdfs） */
  pdfUrls: string[];
  dataUrls: string[];
  truncated: boolean;
}

interface PdfResult {
  url: string;
  text: string;
  foundIn: string[];
  file?: string;
  bytes?: number;
  error?: string;
}

/** 起點：額外網址、已知的淨值頁、對外淨值頁，以及 /w/mcp/ 底下常見的頁面編號（猜的，404 也記下來）。 */
function seeds(code: string, extra: string[] = []): string[] {
  const guesses = Array.from({ length: 15 }, (_, i) => `${BASE_URL}/w/mcp/mcp${String(i + 1).padStart(2, '0')}.djhtm?a=${code}`);
  return [...extra, navUrl(code), publicNavUrl(code), ...guesses];
}

async function probe(code: string, extra: string[], pdfs: Map<string, PdfResult>): Promise<CodeResult> {
  const dir = join(OUT, code);
  mkdirSync(dir, { recursive: true });
  const seen = new Set<string>();
  const queue: { url: string; depth: number }[] = seeds(code, extra).map((url) => ({ url, depth: 0 }));
  const result: CodeResult = { code, pages: [], pdfUrls: [], dataUrls: [], truncated: false };
  const dataUrls = new Set<string>();
  let saved = 0;
  let requests = 0;

  while (queue.length) {
    if (saved >= MAX_PAGES_PER_CODE || requests >= MAX_REQUESTS_PER_CODE) {
      result.truncated = true;
      break;
    }
    const { url, depth } = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    requests++;
    const page: PageResult = { url, status: '', depth };
    try {
      const { status, type, buf } = await get(url);
      Object.assign(page, { status, type, bytes: buf.length });
      if (status === 200 && isTextType(type) && buf.subarray(0, 4).toString() !== '%PDF') {
        const { html, charset, charsetSource } = decodeHtml(buf, type);
        Object.assign(page, { charset, charsetSource, file: `${fixtureName(url)}.html` });
        writeFileSync(join(dir, page.file!), html);
        saved++;
        page.summary = summarizePage(html);
        const links = findLinks(html, url, code);
        for (const p of links.pdfs) {
          const cur = pdfs.get(p.url) ?? { url: p.url, text: p.text, foundIn: [] };
          if (!cur.foundIn.includes(code)) cur.foundIn.push(code);
          if (!cur.text && p.text) cur.text = p.text;
          pdfs.set(p.url, cur);
          if (!result.pdfUrls.includes(p.url)) result.pdfUrls.push(p.url);
        }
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
  result.dataUrls = [...dataUrls];
  return result;
}

async function downloadPdfs(pdfs: Map<string, PdfResult>) {
  mkdirSync(join(OUT, '_pdf'), { recursive: true });
  let n = 0;
  for (const item of pdfs.values()) {
    if (n >= MAX_PDFS) {
      item.error = `超過 ${MAX_PDFS} 份上限，未下載`;
      continue;
    }
    try {
      const { status, buf } = await get(item.url);
      if (status === 200 && buf.subarray(0, 4).toString() === '%PDF') {
        item.file = `_pdf/${fixtureName(item.url)}.pdf`;
        item.bytes = buf.length;
        writeFileSync(join(OUT, item.file), buf);
        n++;
      } else item.error = `HTTP ${status}，或不是 PDF`;
    } catch (e) {
      item.error = (e as Error).message;
    }
    console.error(`PDF ${item.file ?? item.error} ${item.url}`);
    await sleep(DELAY_MS);
  }
}

function report(results: CodeResult[], pdfs: PdfResult[]): string {
  const out: string[] = ['# PR 1 實測報告', '', `產生時間：${new Date().toISOString()}`, ''];
  for (const r of results) {
    out.push(`## ${r.code}`, '');
    if (r.truncated) out.push(`> 達到上限（成功 ${MAX_PAGES_PER_CODE} 頁或請求 ${MAX_REQUESTS_PER_CODE} 次），佇列裡還有頁面沒抓。`, '');
    out.push('| 狀態 | 深度 | 頁面 | 類型／編碼 | 標題 | 表格（表頭／列數／日期範圍） | 關鍵字 | 動態載入跡象 | 文字長度 |', '|---|---|---|---|---|---|---|---|---|');
    for (const p of r.pages) {
      const s = p.summary;
      const tables = s?.tables
        .filter((t) => t.rows > 1)
        .slice(0, 6)
        .map((t) => {
          const head = t.header.map((row) => row.slice(0, 10).join('、')).join(' ／ ');
          const range = t.dateRange ? `，${t.dateRange.from}～${t.dateRange.to}（${t.dateRange.count} 個日期）` : '';
          return `${head}（${t.rows} 列${range}）`;
        })
        .map(mdCell)
        .join('<br>');
      const kw = s ? Object.entries(s.keywords).map(([k, n]) => `${k}×${n}`).join(' ') : '';
      const link = p.file ? `[${p.file}](${r.code}/${p.file})<br>` : '';
      const type = [p.type, p.charset && `${p.charset}（${p.charsetSource}）`, p.bytes !== undefined && `${p.bytes} bytes`].filter(Boolean).join('<br>');
      out.push(
        `| ${mdCell(p.status)} | ${p.depth} | ${link}${mdCell(p.url)} | ${mdCell(type)} | ${mdCell(s?.title)} | ${tables ?? ''} | ${mdCell(kw)} | ${mdCell(s?.dynamicHints.join(' '))} | ${s?.textLength ?? ''} |`,
      );
    }
    out.push('', '**script 裡的資料網址**', '');
    if (!r.dataUrls.length) out.push('- 無');
    for (const d of r.dataUrls) out.push(`- ${d}`);
    out.push('');
  }
  out.push('## PDF（依網址去重）', '');
  if (!pdfs.length) out.push('- 沒有找到 PDF 連結');
  for (const p of pdfs)
    out.push(`- ${mdCell(p.text || '（無連結文字）')}（出現在 ${p.foundIn.join('、')}）：${p.url} ${p.file ? `→ [${p.file}](${p.file})（${p.bytes} bytes）` : `（${p.error}）`}`);
  return out.join('\n') + '\n';
}

const args = parseArgs(process.argv.slice(2));
if (args.unknown.length) {
  console.error(`看不懂的參數：${args.unknown.join(' ')}\n用法：npm run probe -- [DMA003 ...] [https://起點網址 ...]`);
  process.exit(1);
}
const list = args.codes.length ? args.codes : DEFAULT_CODES;
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const pdfMap = new Map<string, PdfResult>();
const results: CodeResult[] = [];
for (const [i, code] of list.entries()) results.push(await probe(code, i === 0 ? args.urls : [], pdfMap));
await downloadPdfs(pdfMap);
const pdfs = [...pdfMap.values()];
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ results, pdfs }, null, 2));
writeFileSync(join(OUT, 'REPORT.md'), report(results, pdfs));
const pages = results.reduce((n, r) => n + r.pages.filter((p) => p.file).length, 0);
const pdfBytes = pdfs.reduce((n, p) => n + (p.file ? statSync(join(OUT, p.file)).size : 0), 0);
console.error(
  `\n完成：${list.length} 檔，存了 ${pages} 個頁面、${pdfs.filter((p) => p.file).length} 份 PDF（${(pdfBytes / 1e6).toFixed(1)} MB）。報告在 test/fixtures/probe/REPORT.md`,
);
