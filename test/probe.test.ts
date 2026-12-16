import iconv from 'iconv-lite';
import { describe, expect, it } from 'vitest';
import { decodeHtml, findLinks, fixtureName, isTextType, mdCell, parseArgs, summarizePage } from '../scripts/probe-lib.js';

const BASE = 'https://cardif.moneydj.com/w/mcp/mcp02.djhtm?a=DMA003';

describe('probe-lib', () => {
  it('decodes by header, meta (even after 2KB), valid UTF-8, else Big5', () => {
    const big5 = iconv.encode('<html><body>淨值</body></html>', 'big5');
    expect(decodeHtml(big5)).toMatchObject({ charset: 'big5', charsetSource: 'default' });
    expect(decodeHtml(big5).html).toContain('淨值');
    const late = Buffer.from(`<head>${' '.repeat(4000)}<meta charset="utf-8"></head><body>撥回</body>`);
    expect(decodeHtml(late)).toMatchObject({ charset: 'utf-8', charsetSource: 'meta' });
    expect(decodeHtml(Buffer.from('<body>撥回</body>'))).toMatchObject({ charsetSource: 'utf8-valid' });
    expect(decodeHtml(big5, 'text/html; charset=big5')).toMatchObject({ charsetSource: 'header' });
  });

  it('treats only text-like content types as pages', () => {
    expect(isTextType('text/html; charset=big5')).toBe(true);
    expect(isTextType('application/json')).toBe(true);
    expect(isTextType('image/png')).toBe(false);
    expect(isTextType('application/vnd.ms-excel')).toBe(false);
  });

  it('follows same-site links about the code only, collects PDFs and data URLs', () => {
    const html = `
      <a href="mcp03.djhtm?a=DMA003">績效</a>
      <a href="/w/mcp/mcp05.djhtm?a=DMA003">撥回紀錄</a>
      <a href="/w/mcp/mcp02.djhtm?a=DMA999">別檔</a>
      <a href="/w/other/page.djhtm">無關</a>
      <a href="https://example.com/x?a=DMA003">外站</a>
      <a href="javascript:void(0)">js</a>
      <iframe src="/w/frame.djhtm"></iframe>
      <a href="https://life.cardif.com.tw/documents/418719/1546575/003-004.pdf">投資帳戶介紹</a>
      <button onclick="window.open('https://life.cardif.com.tw/documents/x/report.pdf')">月報</button>
      <script>
        $.ajax({ url: '/w/api/perf.ashx?a=DMA003' });
        var spinner = '/images/ajax-loader.gif';
        var lib = 'https://ajax.googleapis.com/ajax/libs/jquery.js';
        window.open('/w/mcp/mcp09.djhtm?a=DMA003');
      </script>`;
    const r = findLinks(html, BASE, 'DMA003');
    expect(r.pages.sort()).toEqual(
      [
        'https://cardif.moneydj.com/w/mcp/mcp03.djhtm?a=DMA003',
        'https://cardif.moneydj.com/w/mcp/mcp05.djhtm?a=DMA003',
        'https://cardif.moneydj.com/w/frame.djhtm',
        'https://cardif.moneydj.com/w/mcp/mcp09.djhtm?a=DMA003',
      ].sort(),
    );
    expect(r.pdfs).toEqual([
      { url: 'https://life.cardif.com.tw/documents/418719/1546575/003-004.pdf', text: '投資帳戶介紹' },
      { url: 'https://life.cardif.com.tw/documents/x/report.pdf', text: '' },
    ]);
    expect(r.dataUrls).toEqual(['https://cardif.moneydj.com/w/api/perf.ashx?a=DMA003']);
  });

  it('summarizes two-row theads, date ranges, keywords and dynamic-loading hints', () => {
    const html = `<title>績效</title><table><tr><td><table>
        <thead><tr><th>類型</th><th colspan="2">累積報酬率</th></tr><tr><th></th><th>一年</th><th>三年</th></tr></thead>
        <tr><td>含撥回</td><td>5.1%</td><td>9%</td></tr><tr><td>不含撥回</td><td>-0.2%</td><td>1%</td></tr></table></td></tr></table>
      <table><tr><th>日期</th><th>淨值</th></tr><tr><td>2026/12/10</td><td>9.9</td></tr><tr><td>2026/06/01</td><td>9.5</td></tr></table>
      <script>$('#t').DataTable();</script>`;
    const s = summarizePage(html);
    expect(s.title).toBe('績效');
    expect(s.tables[0].header).toEqual([
      ['類型', '累積報酬率'],
      ['', '一年', '三年'],
    ]);
    expect(s.tables[1]).toMatchObject({ rows: 3, dateRange: { from: '2026/06/01', to: '2026/12/10', count: 2 } });
    // 子字串也算：「不含撥回」裡也有「含撥回」
    expect(s.keywords).toMatchObject({ 含撥回: 2, 不含撥回: 1, 報酬: 1 });
    expect(s.dynamicHints).toContain('DataTable');
  });

  it('builds fixture names that never collide across paths', () => {
    expect(fixtureName('https://cardif.moneydj.com/w/mcp/mcp02.djhtm?a=DMA003')).toMatch(/^mcp02__a_DMA003__[0-9a-f]{6}$/);
    expect(fixtureName('https://x.tw/2026/report.pdf')).not.toBe(fixtureName('https://x.tw/2025/report.pdf'));
  });

  it('escapes markdown cells and validates CLI arguments', () => {
    expect(mdCell('a|b\nc')).toBe('a\\|b c');
    expect(parseArgs(['DMA3', 'dma112', 'https://life.cardif.com.tw/x', 'DMA'])).toEqual({
      codes: ['DMA003', 'DMA112'],
      urls: ['https://life.cardif.com.tw/x'],
      unknown: ['DMA'],
    });
  });
});
