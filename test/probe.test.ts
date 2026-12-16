import iconv from 'iconv-lite';
import { describe, expect, it } from 'vitest';
import { decodeHtml, findLinks, fixtureName, summarizePage } from '../scripts/probe-lib.js';

const BASE = 'https://cardif.moneydj.com/w/mcp/mcp02.djhtm?a=DMA003';

describe('probe-lib', () => {
  it('decodes Big5 by default and honours a UTF-8 meta charset', () => {
    const big5 = iconv.encode('<html><body>淨值</body></html>', 'big5');
    expect(decodeHtml(big5).html).toContain('淨值');
    const utf8 = Buffer.from('<meta charset="utf-8"><body>撥回</body>');
    expect(decodeHtml(utf8)).toMatchObject({ charset: 'utf-8' });
    expect(decodeHtml(utf8).html).toContain('撥回');
  });

  it('follows same-site links about the code, collects PDFs and data URLs', () => {
    const html = `
      <a href="mcp03.djhtm?a=DMA003">績效</a>
      <a href="/w/mcp/mcp05.djhtm?a=DMA003">撥回紀錄</a>
      <a href="/w/other/page.djhtm">無關</a>
      <a href="https://example.com/x?a=DMA003">外站</a>
      <a href="javascript:void(0)">js</a>
      <iframe src="/w/frame.djhtm"></iframe>
      <a href="https://life.cardif.com.tw/documents/418719/1546575/003-004.pdf">投資帳戶介紹</a>
      <script>$.ajax({ url: '/w/api/perf.ashx?a=DMA003' }); window.open('/w/mcp/mcp09.djhtm?a=DMA003');</script>`;
    const r = findLinks(html, BASE, 'DMA003');
    expect(r.pages).toEqual(
      expect.arrayContaining([
        'https://cardif.moneydj.com/w/mcp/mcp03.djhtm?a=DMA003',
        'https://cardif.moneydj.com/w/mcp/mcp05.djhtm?a=DMA003',
        'https://cardif.moneydj.com/w/frame.djhtm',
        'https://cardif.moneydj.com/w/mcp/mcp09.djhtm?a=DMA003',
      ]),
    );
    expect(r.pages).not.toContain('https://cardif.moneydj.com/w/other/page.djhtm');
    expect(r.pages.some((p) => p.includes('example.com'))).toBe(false);
    expect(r.pdfs).toEqual([{ url: 'https://life.cardif.com.tw/documents/418719/1546575/003-004.pdf', text: '投資帳戶介紹' }]);
    expect(r.dataUrls).toEqual(['https://cardif.moneydj.com/w/api/perf.ashx?a=DMA003']);
  });

  it('summarizes inner tables, keywords and dynamic-loading hints', () => {
    const html = `<title>績效</title><table><tr><td><table>
        <tr><th>期間</th><th>含撥回報酬</th><th>不含撥回報酬</th></tr>
        <tr><td>一年</td><td>5.1%</td><td>-0.2%</td></tr></table></td></tr></table>
      <script>$('#t').DataTable();</script>`;
    const s = summarizePage(html);
    expect(s.title).toBe('績效');
    expect(s.tables).toEqual([{ header: ['期間', '含撥回報酬', '不含撥回報酬'], rows: 2 }]);
    // 子字串也算：「不含撥回」裡也有「含撥回」
    expect(s.keywords).toMatchObject({ 含撥回: 2, 不含撥回: 1, 報酬: 2 });
    expect(s.dynamicHints).toContain('DataTable');
  });

  it('builds safe fixture names', () => {
    expect(fixtureName('https://cardif.moneydj.com/w/mcp/mcp02.djhtm?a=DMA003')).toBe('mcp02__a_DMA003');
    expect(fixtureName('https://cardif.moneydj.com/main.asp?sUrl=$W$MCP$MCP02]DJHTM{A}DMA003')).toBe('main__sUrl_W_MCP_MCP02_DJHTM_A_DMA003');
  });
});
