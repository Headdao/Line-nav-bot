import { UNIFIED_DISCLAIMER } from '../src/core/app-config.js';
import { readFileSync } from 'node:fs';
import iconv from 'iconv-lite';
import { describe, expect, it } from 'vitest';
import { FEATURED_CODES, NAME_OVERRIDES, PRODUCTS, QUERY_URL } from '../src/config.js';
import { parseFundName, seriesNameFromTitle } from '../src/core/naming.js';
import { buildCatalog, buildLines, formatCodes, formatReport, LINE_TEXT_LIMIT } from '../src/core/report.js';
import type { NavPoint } from '../src/core/types.js';
import { parseNavPage, parseProductPage } from '../src/scraper/parse.js';
import { annuityName, discoverProducts, parseProductList } from '../src/core/changes.js';

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const pages = ['UA0054', 'UA0093', 'UA0078'].map((c) => parseProductPage(c, fx(`${c.toLowerCase()}.html`)));

// 2026/12/10 官網實際淨值
const d = '2026/12/10';
const navs: Record<string, NavPoint> = Object.fromEntries(
  Object.entries({
    DMA114: '9.77', DMA115: '9.77', DMA116: '9.38', DMA117: '9.38', DMA118: '9.31', DMA119: '9.31',
    DMA122: '9.07', DMA123: '9.07', DMA128: '9.94', DMA129: '9.94', DMA068: '9.33', DMA069: '9.33',
    DMA087: '9.06', DMA088: '9.06', DMA127: '7.81', DMA083: '18.22', DMA084: '24.28',
  }).map(([k, v]) => [k, { date: d, nav: v }]),
);
const opts = { nameOverrides: NAME_OVERRIDES, queryUrl: QUERY_URL };

describe('parse', () => {
  it('reads product title and DMA rows', () => {
    expect(pages[1].title).toBe('法商法國巴黎人壽價值大師變額年金保險');
    expect(pages[1].funds.map((f) => f.code)).toEqual(['DMA128', 'DMA129']);
    expect(pages[0].funds).toHaveLength(12);
  });

  it('reads the mixed layout with mutual funds (UA0072)', () => {
    const p = parseProductPage('ua0072', fx('ua0072.html'));
    expect(seriesNameFromTitle(p.title)).toBe('新滿威利');
    expect(p.funds).toHaveLength(15);
    expect(p.funds.some((f) => f.code === 'AB009')).toBe(false);
    expect(p.funds[0]).toMatchObject({ code: 'DMA127', currency: '新臺幣' });
    expect(p.funds[0].rawName).toContain('台灣金贊');
  });

  it('keeps only DMA rows when a page mixes mutual funds and ETFs', () => {
    const row = (...c: string[]) => `<tr>${c.map((x) => `<td>${x}</td>`).join('')}</tr>`;
    const html = `<h3>法商法國巴黎人壽測試變額年金保險</h3><table>
      <tr><th>幣別</th><th>代碼</th><th>名稱</th></tr>
      ${row('', '一般基金', '美元', 'AB009', '聯博 - 短期債券基金A2股')}
      ${row('', 'ETF', '美元', 'VTI', 'Vanguard 整體股市ETF')}
      ${row('', 'ETF', '新臺幣', '0050', '元大台灣50')}
      ${row('', '美元', 'DMA071', '法國巴黎人壽環球得利投資帳戶(委託貝萊德投信運用操作)-月撥現')}
      ${row('美元', 'DMA072', '法國巴黎人壽環球得利投資帳戶(委託貝萊德投信運用操作)-轉投入')}
    </table>`;
    const p = parseProductPage('ua9999', html);
    expect(p.funds.map((f) => f.code)).toEqual(['DMA071', 'DMA072']);
    expect(p.others).toBe(3);
    const none = parseProductPage('ua9998', html.split('\n').filter((l) => !l.includes('DMA07')).join('\n'));
    expect(none.funds).toEqual([]);
    expect(none.others).toBe(3);
  });

  it('reads product names from the official product list page', () => {
    const html = `<a class="link" href="http://cardif.moneydj.com/w/SearchFund/queryProd.djhtm?q=享富足" target="_blank">投資標的請按此</a>
      <a href="http://cardif.moneydj.com/w/SearchFund/queryProd.djhtm?q=%E6%96%B0%E6%BB%BF%E5%A8%81%E5%88%A9">投資標的請按此</a>
      <a href="http://cardif.moneydj.com/w/SearchFund/queryProd.djhtm?q=享富足">投資標的請按此</a>`;
    expect(parseProductList(html)).toEqual(['享富足', '新滿威利']);
    expect(annuityName('法商法國巴黎人壽新滿威利變額年金保險')).toBe('新滿威利');
    expect(annuityName('法商法國巴黎人壽新滿威利外幣變額年金保險（乙型）')).toBeUndefined();
    expect(annuityName('法商法國巴黎人壽新滿威利變額萬能壽險')).toBeUndefined();
  });

  it('picks the newest annuity page with DMA when names repeat', () => {
    const f = { code: 'DMA200', currency: '美元', rawName: 'x' };
    const t = '法商法國巴黎人壽重名變額年金保險';
    const pages = [
      { code: 'UA0120', title: t, funds: [f] },
      { code: 'UA0030', title: t, funds: [{ ...f, code: 'DMA001' }] },
      { code: 'UA0150', title: t, funds: [], others: 3 },
    ];
    expect(discoverProducts(['重名'], pages, new Set()).added).toEqual([{ code: 'UA0120', seriesName: '重名', complete: true }]);
  });

  it('reads latest NAV first, including from Big5 bytes', () => {
    const html = iconv.decode(iconv.encode(fx('nav-dma128.html'), 'big5'), 'big5');
    expect(parseNavPage(html)[0]).toEqual({ date: '2026/12/10', nav: '9.94' });
    expect(parseNavPage(html)).toHaveLength(2);
  });
});

describe('naming', () => {
  it('cleans series names and keeps 外幣', () => {
    expect(seriesNameFromTitle('法商法國巴黎人壽鑫動100變額年金保險')).toBe('鑫動100');
    expect(seriesNameFromTitle('法商法國巴黎人壽好利外幣變額年金保險（乙型）')).toBe('好利外幣');
    expect(seriesNameFromTitle('法商法國巴黎人壽XX變額萬能壽險')).toBe('XX');
  });

  it('splits manager, account, variant, suffix and closed flag', () => {
    const f = parseFundName(pages[0].funds.find((x) => x.code === 'DMA117')!);
    expect(f).toMatchObject({ manager: '安聯', account: '豐收富利2主題趨勢ESG', variant: '轉投入', suffix: 'PLUS', closed: false });
    const c = parseFundName(pages[0].funds.find((x) => x.code === 'DMA068')!);
    expect(c).toMatchObject({ manager: '摩根', variant: '月撥現', suffix: '', closed: true });
    expect(parseFundName(pages[2].funds.find((x) => x.code === 'DMA127')!).variant).toBe('月撥現N');
  });

  it('formats code ranges', () => {
    expect(formatCodes(['DMA119', 'DMA118'])).toBe('DMA118/119');
  });
});

describe('report', () => {
  const catalog = buildCatalog(PRODUCTS, pages);

  it('assigns duplicated funds to the first product', () => {
    expect(catalog.funds.get('DMA115')!.seriesName).toBe('豐收富利');
  });

  it('matches the featured sample', () => {
    const [text] = formatReport(buildLines(catalog, navs, FEATURED_CODES, opts), opts);
    expect(text).toBe(
      [
        '💎法巴人壽淨值速報',
        '',
        '《豐收富利》2026/12/10',
        '🔸摩根-豐收富利PLUS(DMA114/115)：9.77',
        '🔸安聯-豐收富利2 主題趨勢 PLUS(DMA116/117)：9.38',
        '🔸中信-豐收富利3 AB雙核心(DMA118/119)：9.31',
        '🔸中信-主動增益(DMA122/123)：9.07',
        '',
        '《價值大師》2026/12/10',
        '📈中信-Shiller全球多元(DMA128/129)：9.94',
        '',
        '🔷以下投資標的於2023/7/1後不提供新契約',
        '🔹摩根-豐收富利(DMA068/069)：9.33',
        '🔹安聯-豐收富利2 主題趨勢(DMA087/088)：9.06',
        '',
        '🔎淨值查詢連結',
        'https://reurl.cc/qabl4E',
        UNIFIED_DISCLAIMER,
      ].join('\n'),
    );
  });

  it('keeps 累積 and N classes on their own lines', () => {
    const [text] = formatReport(buildLines(catalog, navs, ['DMA127', 'DMA083', 'DMA084'], opts), opts);
    expect(text).toContain('《鑫動100》2026/12/10');
    expect(text).toContain('🔸台新-新臺幣台灣金贊(DMA083)：18.22');
    expect(text).toContain('🔸台新-新臺幣台灣金贊-月撥現N(DMA127)：7.81');
    expect(text).toContain('🔸台新-新臺幣台灣金贊-累積(DMA084)：24.28');
  });

  it('splits a pair whose NAVs differ and labels each line', () => {
    const n = { ...navs, DMA119: { date: d, nav: '9.30' } };
    const lines = buildLines(catalog, n, ['DMA118', 'DMA119'], opts);
    expect(lines.map((l) => l.name)).toEqual(['中信-豐收富利3 AB雙核心-月撥現', '中信-豐收富利3 AB雙核心-轉投入']);
  });

  it('notes a line whose date differs from its series', () => {
    const n = { ...navs, DMA122: { date: '2026/12/09', nav: '9.23' }, DMA123: { date: '2026/12/09', nav: '9.23' } };
    const [text] = formatReport(buildLines(catalog, n, FEATURED_CODES, opts), opts);
    expect(text).toContain('🔸中信-主動增益(DMA122/123)：9.23(12/09)');
  });

  it('splits long reports into chunks within the LINE limit', () => {
    const many = Array.from({ length: 200 }, (_, i) => ({
      codes: [`DMA${i}`], name: 'X'.repeat(40), nav: '1.00', date: d, closed: false,
      seriesName: `S${i % 20}`, emoji: '🔸', seriesOrder: i % 20,
    }));
    const chunks = formatReport(many, opts);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(LINE_TEXT_LIMIT);
  });
});
