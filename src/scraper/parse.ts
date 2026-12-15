import * as cheerio from 'cheerio';
import type { NavPoint, ProductPage, RawFund } from '../core/types.js';

/** 解析保單頁（/w/prodinfo/productlistinfo2.djhtm?a=UAxxxx），只取 DMA 帳戶。 */
export function parseProductPage(code: string, html: string): ProductPage {
  const $ = cheerio.load(html);
  const title = $('h3').first().text().trim();
  const funds: RawFund[] = [];
  let others = 0;
  $('tr').each((_, tr) => {
    // 商品頁有兩種版面：只有類全委的三欄（幣別、代號、名稱），以及混合一般基金的多欄（如 UA0072）。
    // 都以「代號」那一欄定位：前一欄是幣別、後一欄是名稱。
    const cells = $(tr).find('td').map((_, td) => $(td).text().trim()).get();
    // 只收類全委（DMA 代號）；一般基金、ETF 等其他標的只計數、不收
    const i = cells.findIndex((c) => /^DMA\d+$/.test(c));
    if (i < 1 || i + 1 >= cells.length) {
      if (cells.length >= 3 && cells.filter(Boolean).length >= 2) others++;
      return;
    }
    funds.push({ code: cells[i], currency: cells[i - 1], rawName: cells[i + 1] });
  });
  return { code: code.toUpperCase(), title, funds, others };
}

/** 解析淨值頁（/w/mcp/mcp02.djhtm?a=DMAxxx），回傳由新到舊的淨值。 */
export function parseNavPage(html: string): NavPoint[] {
  const $ = cheerio.load(html);
  const table = $('table')
    .filter((_, t) => $(t).find('th').first().text().trim() === '日期' && $(t).text().includes('淨值'))
    .first();
  const points: NavPoint[] = [];
  table.find('tr').each((_, tr) => {
    const tds = $(tr).find('td');
    if (tds.length < 2) return;
    const date = $(tds[0]).text().trim();
    const nav = $(tds[1]).text().trim();
    if (/^\d{4}\/\d{2}\/\d{2}$/.test(date) && /^[\d.]+$/.test(nav)) points.push({ date, nav });
  });
  return points;
}
