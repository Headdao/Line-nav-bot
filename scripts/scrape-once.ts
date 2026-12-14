/**
 * 手動實測：抓設定中的保單與全部標的淨值，印出 7 檔精選速報與全量速報。
 * 用法：npm run scrape:once            （精選）
 *       npm run scrape:once -- --all   （全部標的）
 */
import { FEATURED_CODES, NAME_OVERRIDES, PRODUCTS, QUERY_URL } from '../src/config.js';
import { buildCatalog, buildLines, formatReport } from '../src/core/report.js';
import { fetchNavs, fetchProduct } from '../src/scraper/fetch.js';

const all = process.argv.includes('--all');
const t0 = Date.now();
const pages = await Promise.all(PRODUCTS.map((p) => fetchProduct(p.code)));
for (const p of pages) console.error(`${p.code} ${p.title}：${p.funds.length} 檔`);
const catalog = buildCatalog(PRODUCTS, pages);
const codes = [...catalog.funds.keys()];
const { navs, failed } = await fetchNavs(all ? codes : FEATURED_CODES);
console.error(`淨值 ${Object.keys(navs).length} 檔成功，失敗 ${failed.length} 檔 ${failed.join(',')}，耗時 ${((Date.now() - t0) / 1000).toFixed(1)} 秒\n`);
const opts = { nameOverrides: NAME_OVERRIDES, queryUrl: QUERY_URL };
const chunks = formatReport(buildLines(catalog, navs, all ? codes : FEATURED_CODES, opts), opts);
chunks.forEach((c, i) => console.log(`${chunks.length > 1 ? `--- 第 ${i + 1} 段（${c.length} 字）---\n` : ''}${c}\n`));
