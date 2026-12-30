import iconv from 'iconv-lite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CHECK =
  '<html><head><meta http-equiv="Content-Type" content="text/html;charset=utf-8" /></head><body>安全驗證 請回答以下安全驗證問題,證明您不是機器人? 答案: 確認</body></html>';
const NAV =
  '<html><head><meta http-equiv="Content-Type" content="text/html; charset=big5"></head><body><table><tr><th>日期</th><th>淨值</th></tr><tr><td>2026/12/29</td><td>10.12</td></tr></table></body></html>';
const ok = (body: Buffer) => new Response(new Uint8Array(body), { status: 200 });

/** 請求間隔和被擋狀態是模組層級的，每個測試重新載入 */
const load = async () => {
  vi.resetModules();
  return import('../src/scraper/fetch.js');
};

describe('官網請求', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('decodes by the declared charset', async () => {
    const { decodePage, isBotCheckPage } = await load();
    expect(isBotCheckPage(decodePage(Buffer.from(CHECK)))).toBe(true);
    expect(decodePage(iconv.encode(NAV, 'big5'))).toContain('淨值');
    expect(isBotCheckPage(NAV)).toBe(false);
  });

  it('spaces requests even when callers start them all at once', async () => {
    const { fetchPage, REQUEST_GAP_MS } = await load();
    const at: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => (at.push(Date.now()), ok(iconv.encode(NAV, 'big5')))));
    const all = Promise.all(Array.from({ length: 5 }, (_, i) => fetchPage(`https://x/${i}`)));
    await vi.runAllTimersAsync();
    await all;
    expect(at).toHaveLength(5);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(REQUEST_GAP_MS);
  });

  it('stops hitting the site once the bot check appears, and tries again after the block window', async () => {
    const { fetchProduct, fetchPage, BotCheckError } = await load();
    const f = vi.fn(async () => ok(Buffer.from(CHECK)));
    vi.stubGlobal('fetch', f);
    const all = Promise.allSettled(Array.from({ length: 26 }, (_, i) => fetchProduct(`UA${i}`)));
    await vi.runAllTimersAsync();
    expect((await all).every((r) => r.status === 'rejected' && r.reason instanceof BotCheckError)).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);

    f.mockImplementation(async () => ok(iconv.encode(NAV, 'big5')));
    await expect(fetchPage('https://x/')).rejects.toThrow('安全驗證');
    vi.advanceTimersByTime(10 * 60_000 + 1);
    await expect(fetchPage('https://x/')).resolves.toContain('淨值');
  });

  it('keeps navs already fetched and marks the rest failed when blocked midway', async () => {
    const { fetchNavs } = await load();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => ok(++n <= 2 ? iconv.encode(NAV, 'big5') : Buffer.from(CHECK))));
    const codes = Array.from({ length: 10 }, (_, i) => `DMA${100 + i}`);
    const p = fetchNavs(codes);
    await vi.runAllTimersAsync();
    const r = await p;
    expect(Object.keys(r.navs)).toEqual(['DMA100', 'DMA101']);
    expect([...r.failed].sort()).toEqual(codes.slice(2));
    expect(n).toBe(3);
  });
});
