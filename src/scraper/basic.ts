/**
 * 帳戶基本資料頁解析（計畫 PR 10）：/w/mcp/mcp01.djhtm?a=DMAxxx
 *
 * 實測（PR 1，2026/12/16）：純 HTTP、Big5。一張 th／td 交錯的表：受委託投資管理公司、委託投資種類、委託投資範圍、
 * 計價幣別、標的類型、管理費(%)、風險報酬等級、保管費、成立日期、經理人；「文件下載」列有投資帳戶介紹 PDF 的連結。
 * 投資帳戶介紹的網址不能用猜的：DMA001～117 是 life.cardif.com.tw/dmaXXX（再轉到 PDF），
 * DMA118 以後那個短網址是 404，帳戶頁直接連 /documents/418719/1546575/127.pdf。
 */
import * as cheerio from 'cheerio';

export interface BasicPage {
  /** th → td，原文 */
  fields: Record<string, string>;
  /** 風險報酬等級，例如 RR3 */
  rr?: string;
  /** 投資帳戶介紹 PDF（或會轉到 PDF 的短網址） */
  profileUrl?: string;
}

export function parseBasicPage(html: string, base = 'https://cardif.moneydj.com'): BasicPage | undefined {
  const $ = cheerio.load(html);
  const table = $('table')
    .filter((_, t) => $(t).find('th').filter((_, th) => $(th).text().trim() === '標的代碼').length > 0)
    .first();
  if (!table.length) return undefined;
  const fields: Record<string, string> = {};
  let profileUrl: string | undefined;
  table.find('th').each((_, th) => {
    const key = $(th).text().replace(/\s+/g, '');
    const td = $(th).next('td');
    if (!key || !td.length) return;
    if (key === '文件下載') {
      const a = td.find('a').filter((_, a) => $(a).text().includes('投資帳戶介紹')).first();
      const href = a.attr('href');
      if (href) profileUrl = new URL(href, base).toString().replace(/^http:\/\/life\.cardif/, 'https://life.cardif');
      return;
    }
    const v = td.text().replace(/\s+/g, ' ').trim();
    if (v) fields[key] = v;
  });
  if (!Object.keys(fields).length) return undefined;
  const rr = /^RR\s*\d$/i.test(fields['風險報酬等級'] ?? '') ? fields['風險報酬等級'].replace(/\s/g, '').toUpperCase() : undefined;
  return { fields, ...(rr ? { rr } : {}), ...(profileUrl ? { profileUrl } : {}) };
}
