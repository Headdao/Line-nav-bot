import * as cheerio from 'cheerio';
import type { NavPoint, ProductPage, RawFund } from '../core/types.js';

/** 解析保單頁（/w/prodinfo/productlistinfo2.djhtm?a=UAxxxx），只取 DMA 帳戶。 */
export function parseProductPage(code: string, html: string): ProductPage {
  const $ = cheerio.load(html);
  const title = $('h3').first().text().trim();
  const funds: RawFund[] = [];
  $('tr').each((_, tr) => {
    const tds = $(tr).find('td');
    if (tds.length < 3) return;
    const fundCode = $(tds[1]).text().trim();
    if (!/^DMA\d+$/.test(fundCode)) return;
    funds.push({ code: fundCode, currency: $(tds[0]).text().trim(), rawName: $(tds[2]).text().trim() });
  });
  return { code: code.toUpperCase(), title, funds };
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
