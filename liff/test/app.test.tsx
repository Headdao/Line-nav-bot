import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Routes_ } from '../src/App';
import { AppProvider } from '../src/lib/context';
import { formatCodes, headlineDate } from '../src/lib/format';
import { mockApi } from '../src/lib/mock';

afterEach(cleanup);

function renderAt(path: string, api = mockApi()) {
  return render(
    <AppProvider api={api}>
      <MemoryRouter initialEntries={[path]}>
        <Routes_ />
      </MemoryRouter>
    </AppProvider>,
  );
}

describe('format', () => {
  it('formats codes and the headline date', () => {
    expect(formatCodes(['DMA118', 'DMA119'])).toBe('DMA118／119');
    expect(formatCodes(['DMA100'])).toBe('DMA100');
    const row = (date: string) => ({ codes: ['X'], name: 'x', nav: '1', date, closed: false, removable: true });
    expect(headlineDate([{ name: 'a', whole: false, rows: [row('2026/12/12'), row('2026/12/12'), row('2026/12/11')] }])).toEqual({
      raw: '2026/12/12',
      md: '12/12',
      year: '2026',
    });
    expect(headlineDate([])).toBeNull();
  });
});

describe('我的標的', () => {
  it('lists subscriptions by product, with counts, disclaimer and tab bar', async () => {
    renderAt('/');
    expect(await screen.findByRole('heading', { name: '豐收富利' })).toBeTruthy();
    expect(screen.getByText('中信-Shiller全球多元')).toBeTruthy();
    expect(screen.getByText('DMA128／129')).toBeTruthy();
    expect(screen.getByText('5')).toBeTruthy(); // 3 + 1 + 1 檔
    expect(screen.getByText('12/12')).toBeTruthy();
    expect(await screen.findByText(/過去績效不代表未來/)).toBeTruthy();
    expect(screen.getByRole('navigation', { name: '頁面' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /使用說明/ }).getAttribute('href')).toBe('/help');
    expect(document.body.textContent).not.toMatch(/個人整理|非官方/);
  });

  it('edit mode removes one fund or a whole product, and hides the tab bar', async () => {
    const api = mockApi();
    const put = vi.spyOn(api, 'putSubs');
    renderAt('/', api);
    fireEvent.click(await screen.findByRole('button', { name: '編輯' }));
    expect(screen.queryByRole('navigation', { name: '頁面' })).toBeNull();
    // 整個商品裡的列不能單獨移除
    expect(screen.queryByRole('button', { name: '移除 摩根-豐收富利PLUS' })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '移除 中信-Shiller全球多元' })));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113'], series: ['豐收富利'], placement: {} });
    await waitFor(() => expect(screen.queryByText('中信-Shiller全球多元')).toBeNull());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '取消訂閱整個商品' })));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113'], series: [], placement: {} });
    await waitFor(() => expect(screen.queryByRole('heading', { name: '豐收富利' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(screen.getByRole('navigation', { name: '頁面' })).toBeTruthy();
  });

  it('shows an empty state and errors', async () => {
    renderAt('/', mockApi({ codes: [], series: [], placement: {} }));
    expect(await screen.findByText(/還沒有訂閱任何標的/)).toBeTruthy();
    cleanup();
    const api = mockApi();
    api.me = async () => {
      throw new Error('請重新開啟頁面登入');
    };
    renderAt('/', api);
    expect((await screen.findByRole('alert')).textContent).toContain('請重新開啟頁面登入');
  });

  it('records a LIFF open once per launch', async () => {
    const api = mockApi();
    const opened = vi.spyOn(api, 'opened');
    renderAt('/', api);
    await screen.findByRole('heading', { name: '豐收富利' });
    expect(opened).toHaveBeenCalledTimes(1);
  });
});

describe('other pages', () => {
  it('has a help page and placeholders instead of 404s', async () => {
    renderAt('/help');
    expect(screen.getByRole('heading', { name: '使用說明' })).toBeTruthy();
    expect(screen.getByText('聚焦標的')).toBeTruthy();
    cleanup();
    renderAt('/focus');
    expect(screen.getByRole('heading', { name: '聚焦標的' })).toBeTruthy();
    expect(screen.getByText('這一頁準備中。')).toBeTruthy();
    cleanup();
    renderAt('/nope');
    expect(screen.getByRole('heading', { name: '找不到這一頁' })).toBeTruthy();
  });
});

describe('編輯模式邊界', () => {
  it('leaves edit mode after removing the last fund, bringing the tab bar back', async () => {
    renderAt('/', mockApi({ codes: ['DMA112', 'DMA113'], series: [], placement: {} }));
    fireEvent.click(await screen.findByRole('button', { name: '編輯' }));
    expect(screen.queryByRole('navigation', { name: '頁面' })).toBeNull();
    // 編輯時不顯示箭頭、不跳頁
    expect(screen.getByText('貝萊德-趨勢得利').closest('a')!.getAttribute('aria-disabled')).toBe('true');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '移除 貝萊德-趨勢得利' })));
    expect(await screen.findByText(/還沒有訂閱任何標的/)).toBeTruthy();
    expect(screen.getByRole('navigation', { name: '頁面' })).toBeTruthy();
  });
});

describe('單檔頁 helpers', () => {
  it('formats signs, period order and the distribution rate', async () => {
    const { signed, pct, periodOrder, perfsDiffer, distOf, navRows } = await import('../src/lib/fund');
    const { mockFund } = await import('../src/lib/mock');
    expect([signed(0.03), signed(-0.05), signed(0), signed(-0.001)]).toEqual(['+0.03', '-0.05', '0.00', '0.00']);
    expect(pct(4.61)).toBe('+4.61%');
    const f = mockFund('DMA112');
    // 設定的期間排前面，其餘照官網順序
    expect(periodOrder(f.perfs.DMA112!, ['一年', '成立以來']).slice(0, 3)).toEqual(['一年', '成立以來', '一個月']);
    expect(perfsDiffer(f)).toBe(true);
    expect(perfsDiffer(mockFund('DMA118'))).toBe(false);
    expect(distOf(f)?.rate?.toFixed(3)).toBe('0.415'); // 0.042 ÷ 10.12
    expect(distOf(mockFund('DMA118'))).toBeNull();
    expect(navRows(f.history).slice(0, 2).map((r) => r.diff)).toEqual([0.03, -0.05]);
    expect(navRows(f.history).at(-1)!.diff).toBeNull();
  });
});

describe('單檔頁', () => {
  it('shows NAV, distribution, perf summary, recent NAVs, settings and the official link', async () => {
    renderAt('/fund/DMA112');
    expect(await screen.findByRole('heading', { name: '貝萊德-趨勢得利' })).toBeTruthy();
    expect(screen.getByText('DMA112 月撥現｜DMA113 轉投入｜美元')).toBeTruthy();
    expect(screen.getByText('10.12', { selector: '.fund-nav-num' })).toBeTruthy();
    expect(screen.getByText('+0.03', { selector: '.fund-change' })).toBeTruthy();
    expect(screen.getByText('0.415%')).toBeTruthy();
    expect(screen.getByText(/依撥回金額 ÷ 基準日淨值換算/)).toBeTruthy();
    expect(screen.getByText('+4.61%')).toBeTruthy(); // 一年含撥回
    expect(screen.getByText('-2.20%')).toBeTruthy(); // 成立以來不含撥回
    expect(document.querySelectorAll('.nav-row').length).toBe(3);
    expect(await screen.findByText('已訂閱')).toBeTruthy();
    expect(screen.getByRole('link', { name: /所屬商品/ }).getAttribute('href')).toBe('/fund/DMA112/settings');
    expect(screen.getByRole('link', { name: '官網淨值頁' }).getAttribute('href')).toBe('https://n.headdao.tw/DMA112');
    expect(await screen.findByText(/過去績效不代表未來/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/個人整理|非官方/);
  });

  it('says data is pending, and a whole-product fund cannot be removed here', async () => {
    renderAt('/fund/DMA118');
    expect(await screen.findByText(/績效資料準備中/)).toBeTruthy();
    expect(screen.getByText('撥回資料準備中。')).toBeTruthy();
    expect(await screen.findByText('已訂閱整個商品')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '取消訂閱' })).toBeNull();
    expect(screen.getByText(/整個「豐收富利」訂閱的一部分/)).toBeTruthy();
  });

  it('unsubscribes and subscribes the whole group', async () => {
    const api = mockApi();
    const put = vi.spyOn(api, 'putSubs');
    renderAt('/fund/DMA112', api);
    const off = await screen.findByRole('button', { name: '取消訂閱' });
    await act(async () => fireEvent.click(off));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA128', 'DMA129'], series: ['豐收富利'], placement: {} });
    const on = await screen.findByRole('button', { name: '訂閱' });
    await act(async () => fireEvent.click(on));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA128', 'DMA129', 'DMA112', 'DMA113'], series: ['豐收富利'], placement: {} });
    expect(await screen.findByText('已訂閱')).toBeTruthy();
  });

  it('perf page switches between 月撥現 and 轉投入 when their figures differ', async () => {
    renderAt('/fund/DMA112/perf');
    expect(await screen.findByRole('heading', { level: 1, name: '績效' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '月撥現' }).getAttribute('aria-checked')).toBe('true');
    const rows = () => [...document.querySelectorAll('.table tbody th')].map((x) => x.textContent);
    expect(rows()).toEqual(['一個月', '三個月', '六個月', '今年以來', '一年', '二年', '三年', '成立以來']); // 官網表頭順序
    expect(screen.getByText('+4.61%')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '轉投入' }));
    expect((await screen.findAllByText('+4.58%')).length).toBe(2); // 轉投入含/不含撥回相同
    expect(screen.getByRole('link', { name: /貝萊德-趨勢得利/ }).getAttribute('href')).toBe('/fund/DMA112');
  });

  it('NAV page lists every day, newest first', async () => {
    renderAt('/fund/DMA112/nav');
    expect(await screen.findByText('共 6 筆')).toBeTruthy();
    const dates = [...document.querySelectorAll('.table tbody th')].map((x) => x.textContent);
    expect(dates[0]).toBe('2026/12/12');
    expect(dates.at(-1)).toBe('2026/12/05');
  });

  it('settings page picks which product block the fund goes under', async () => {
    const api = mockApi();
    const put = vi.spyOn(api, 'putSubs');
    renderAt('/fund/DMA112/settings', api);
    const radio = await screen.findByRole('radio', { name: '好利成彰' });
    await waitFor(() => expect((screen.getByRole('radio', { name: /鑫動100/ }) as HTMLInputElement).checked).toBe(true));
    await act(async () => fireEvent.click(radio));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113', 'DMA128', 'DMA129'], series: ['豐收富利'], placement: { DMA112: '好利成彰' } });
    await waitFor(() => expect((screen.getByRole('radio', { name: '好利成彰' }) as HTMLInputElement).checked).toBe(true));
  });

  it('shows not found for an unknown code', async () => {
    renderAt('/fund/DMA999');
    expect(await screen.findByRole('heading', { name: '找不到這一頁' })).toBeTruthy();
  });
});

describe('單檔頁 審查修正', () => {
  it('a whole-product subscription wins over a single one, even if the fund has no NAV today', async () => {
    const { subState, currentProduct } = await import('../src/lib/fund');
    const { mockFund } = await import('../src/lib/mock');
    const f = mockFund('DMA118');
    const me = { codes: ['DMA118', 'DMA119'], series: ['豐收富利'], placement: {}, groups: [] };
    expect(subState(me, f)).toBe('whole');
    expect(currentProduct(me, f)).toBe('豐收富利');
    expect(subState({ ...me, series: [] }, f)).toBe('single');
    expect(subState({ ...me, codes: [], series: [] }, f)).toBe('none');
  });

  it('keeps sign, colour and digits consistent for 4-decimal NAVs', async () => {
    const { navDigits, signed, tone, navText } = await import('../src/lib/fund');
    const d = navDigits('10.1238');
    expect(d).toBe(4);
    expect(signed(0.0004, d)).toBe('+0.0004');
    expect(tone(0.0004, d)).toBe('up');
    // 兩位小數時 0.0004 顯示 0.00，顏色也要是灰
    expect([signed(0.0004), tone(0.0004)]).toEqual(['0.00', 'flat']);
    expect(navText(10.12, '10.1200')).toBe('10.1200');
    expect(navText(10.1, '10.10')).toBe('10.10');
  });

  it('does not claim equal perf when one code has no data, and handles a missing base-date NAV', async () => {
    const { samePerfVariants, perfsDiffer, distOf, summaryPeriods } = await import('../src/lib/fund');
    const { mockFund } = await import('../src/lib/mock');
    const f = mockFund('DMA112');
    const partial = { ...f, perfs: { DMA112: f.perfs.DMA112, DMA113: null } };
    expect(perfsDiffer(partial)).toBe(false);
    expect(samePerfVariants(partial)).toBeNull();
    expect(samePerfVariants({ ...f, perfs: { DMA112: f.perfs.DMA113, DMA113: f.perfs.DMA113 } })).toEqual(['月撥現', '轉投入']);
    const noBase = { ...f, perfs: { ...f.perfs, DMA112: { ...f.perfs.DMA112!, dist: { amount: 0.042, baseDate: '2026/11/16', baseNav: 0 } } } };
    expect(distOf(noBase)).toMatchObject({ baseDate: '2026/11/16', baseNav: null, rate: null });
    expect(summaryPeriods({ asOf: 'x', withDist: { 一個月: 1, 三個月: 2, 六個月: 3 }, withoutDist: {} })).toEqual(['一個月', '三個月']);
  });

  it('main page perf card has the 撥回方式 switcher too', async () => {
    renderAt('/fund/DMA112');
    const sw = await screen.findByRole('radio', { name: '轉投入' });
    fireEvent.click(sw);
    expect((await screen.findAllByText('+4.58%')).length).toBe(2); // 轉投入一年含／不含撥回
    expect(screen.getAllByRole('link', { name: /顯示全部/ })[0].getAttribute('href')).toBe('/fund/DMA112/perf?v=DMA113');
  });

  it('shows the base date with 基準日淨值待更新 when the base-date NAV is missing', async () => {
    const api = mockApi();
    const orig = api.fund;
    api.fund = async (c) => {
      const f = await orig(c);
      return { ...f, perfs: { ...f.perfs, DMA112: { ...f.perfs.DMA112!, dist: { amount: 0.042, baseDate: '2026/11/16', baseNav: 0 } } } };
    };
    renderAt('/fund/DMA112', api);
    expect(await screen.findByText(/基準日淨值待更新/)).toBeTruthy();
    expect(screen.getByText('2026/11/16')).toBeTruthy();
  });
});
