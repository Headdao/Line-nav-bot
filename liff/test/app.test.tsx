import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyLiffPage, Routes_ } from '../src/App';
import { AppProvider } from '../src/lib/context';
import { formatCodes, headlineDate } from '../src/lib/format';
import { MOCK_FOCUS, MOCK_HITS, MOCK_LABELS, mockApi } from '../src/lib/mock';
import { filterLabels, readFilter, spiceRange } from '../src/lib/focus';
import { mockPlatform, type Platform } from '../src/lib/platform';

afterEach(cleanup);

/** 沒有回補過的代號（後端沒有 trend 或只有上線後幾天）：單檔頁維持績效摘要卡 */
function noTrend(api = mockApi()): ReturnType<typeof mockApi> {
  return { ...api, fund: async (c) => ({ ...(await api.fund(c)), trend: undefined }) };
}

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
    expect(await screen.findByText(/以往之投資績效不保證未來之投資收益/)).toBeTruthy();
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
    // 整個商品裡的列也能移除：記進移除清單，商品照樣訂閱，列在組底下可加回（比爾 2026/12/18）
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '移除 摩根-豐收富利PLUS' })));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113', 'DMA128', 'DMA129'], series: ['豐收富利'], placement: {}, excluded: { 豐收富利: ['DMA114', 'DMA115'] } });
    expect(await screen.findByText('已移除：摩根-豐收富利PLUS')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /摩根-豐收富利PLUS/ })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '加回 摩根-豐收富利PLUS' })));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113', 'DMA128', 'DMA129'], series: ['豐收富利'], placement: {}, excluded: {} });
    await waitFor(() => expect(screen.queryByText(/已移除/)).toBeNull());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '移除 中信-Shiller全球多元' })));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113'], series: ['豐收富利'], placement: {}, excluded: {} });
    await waitFor(() => expect(screen.queryByText('中信-Shiller全球多元')).toBeNull());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '取消訂閱整個商品' })));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113'], series: [], placement: {}, excluded: {} });
    await waitFor(() => expect(screen.queryByRole('heading', { name: '豐收富利' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(screen.getByRole('navigation', { name: '頁面' })).toBeTruthy();
  });

  it('cancels a whole product right from the list, without edit mode or a confirm', async () => {
    const api = mockApi();
    const put = vi.spyOn(api, 'putSubs');
    renderAt('/', api);
    await screen.findByRole('heading', { name: '豐收富利' });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '取消訂閱整個商品' })));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113', 'DMA128', 'DMA129'], series: [], placement: {}, excluded: {} });
    await waitFor(() => expect(screen.queryByRole('heading', { name: '豐收富利' })).toBeNull());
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

  it('classifies LIFF pages and deduplicates sub-page switches for the same fund', async () => {
    expect(classifyLiffPage('/')).toBe('mine');
    expect(classifyLiffPage('/search')).toBe('search');
    expect(classifyLiffPage('/focus')).toBe('focus');
    expect(classifyLiffPage('/help')).toBe('help');
    expect(classifyLiffPage('/fund/DMA112')).toBe('fund');
    expect(classifyLiffPage('/fund/dma112/perf')).toBe('fund');
    expect(classifyLiffPage('/fund/DMA112/share')).toBe('share');
    expect(classifyLiffPage('/nope')).toBeUndefined();

    const api = noTrend();
    const pageView = vi.spyOn(api, 'pageView');
    renderAt('/fund/DMA112', api);
    await screen.findByRole('heading', { name: /趨勢得利/ });
    expect(pageView).toHaveBeenCalledTimes(1);
    expect(pageView).toHaveBeenLastCalledWith('fund');

    fireEvent.click(screen.getAllByRole('link', { name: '顯示全部' })[0]);
    await screen.findByRole('heading', { level: 1, name: '績效' });
    expect(pageView).toHaveBeenCalledTimes(1);

    cleanup();
    const api2 = mockApi();
    const pageView2 = vi.spyOn(api2, 'pageView');
    renderAt('/fund/DMA112/share', api2);
    await waitFor(() => expect(pageView2).toHaveBeenCalledWith('share'));
  });
});

describe('other pages', () => {
  it('has a help page and a not-found page', async () => {
    renderAt('/help');
    expect(screen.getByRole('heading', { name: '使用說明' })).toBeTruthy();
    expect(screen.getByText('聚焦標的')).toBeTruthy();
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

describe('左滑移除', () => {
  const track = (name: string) => screen.getByText(name).closest('.swipe-track') as HTMLElement;
  const swipe = (el: HTMLElement, dx: number, dy = 0) => {
    fireEvent.pointerDown(el, { pointerId: 1, pointerType: 'touch', clientX: 300, clientY: 100 });
    fireEvent.pointerMove(el, { pointerId: 1, pointerType: 'touch', clientX: 300 + dx / 2, clientY: 100 + dy / 2 });
    fireEvent.pointerMove(el, { pointerId: 1, pointerType: 'touch', clientX: 300 + dx, clientY: 100 + dy });
    fireEvent.pointerUp(el, { pointerId: 1, pointerType: 'touch', clientX: 300 + dx, clientY: 100 + dy });
  };

  it('swipe left shows the trash button for whole-product and single funds alike', async () => {
    const api = mockApi();
    const put = vi.spyOn(api, 'putSubs');
    renderAt('/', api);
    await screen.findByRole('heading', { name: '豐收富利' });
    // 沒滑開時垃圾桶藏著，螢幕閱讀器也讀不到
    expect(screen.queryByRole('button', { name: '移除 摩根-豐收富利PLUS' })).toBeNull();
    swipe(track('摩根-豐收富利PLUS'), -120);
    expect(track('摩根-豐收富利PLUS').style.transform).toBe('translateX(-88px)');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '移除 摩根-豐收富利PLUS' })));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113', 'DMA128', 'DMA129'], series: ['豐收富利'], placement: {}, excluded: { 豐收富利: ['DMA114', 'DMA115'] } });
    expect(await screen.findByText('已移除：摩根-豐收富利PLUS')).toBeTruthy();
    // 單檔訂閱同樣可以左滑
    swipe(track('中信-Shiller全球多元'), -120);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '移除 中信-Shiller全球多元' })));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113'], series: ['豐收富利'], placement: {}, excluded: { 豐收富利: ['DMA114', 'DMA115'] } });
  });

  it('a short swipe or a vertical scroll does not open; tapping an open row closes it without leaving', async () => {
    renderAt('/');
    await screen.findByRole('heading', { name: '豐收富利' });
    swipe(track('摩根-豐收富利PLUS'), -30);
    expect(track('摩根-豐收富利PLUS').style.transform).toBe('');
    swipe(track('摩根-豐收富利PLUS'), -20, 80);
    expect(track('摩根-豐收富利PLUS').style.transform).toBe('');
    swipe(track('摩根-豐收富利PLUS'), -120);
    // 放手後瀏覽器補的 click 只吞掉，不能把剛滑開的列收回
    fireEvent.click(screen.getByText('摩根-豐收富利PLUS'));
    expect(track('摩根-豐收富利PLUS').style.transform).toBe('translateX(-88px)');
    expect(screen.getByRole('heading', { name: '豐收富利' })).toBeTruthy();
    // 之後再點一下列：收回，不跳到單檔頁
    fireEvent.pointerDown(track('摩根-豐收富利PLUS'), { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 100 });
    fireEvent.pointerUp(track('摩根-豐收富利PLUS'), { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 100 });
    fireEvent.click(screen.getByText('摩根-豐收富利PLUS'));
    expect(screen.getByRole('heading', { name: '豐收富利' })).toBeTruthy();
    expect(track('摩根-豐收富利PLUS').style.transform).toBe('');
    // 第二指放開不打斷第一指的手勢
    const t = track('摩根-豐收富利PLUS');
    fireEvent.pointerDown(t, { pointerId: 3, pointerType: 'touch', clientX: 300, clientY: 100 });
    fireEvent.pointerMove(t, { pointerId: 3, pointerType: 'touch', clientX: 250, clientY: 100 });
    fireEvent.pointerUp(t, { pointerId: 4, pointerType: 'touch', clientX: 100, clientY: 100 });
    fireEvent.pointerCancel(t, { pointerId: 4, pointerType: 'touch' });
    fireEvent.pointerMove(t, { pointerId: 3, pointerType: 'touch', clientX: 180, clientY: 100 });
    fireEvent.pointerUp(t, { pointerId: 3, pointerType: 'touch', clientX: 180, clientY: 100 });
    expect(t.style.transform).toBe('translateX(-88px)');
    fireEvent.pointerDown(t, { pointerId: 5, pointerType: 'touch', clientX: 200, clientY: 100 });
    fireEvent.click(screen.getByText('摩根-豐收富利PLUS'));
    // 只開一列：滑開另一列，前一列收回
    swipe(track('摩根-豐收富利PLUS'), -120);
    swipe(track('中信-Shiller全球多元'), -120);
    expect(track('摩根-豐收富利PLUS').style.transform).toBe('');
    expect(track('中信-Shiller全球多元').style.transform).toBe('translateX(-88px)');
    // 進編輯模式收回，改用減號
    fireEvent.click(screen.getByRole('button', { name: '編輯' }));
    expect(document.querySelector('.swipe-track')).toBeNull();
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
  it('labels the NAV as 撥回日淨值 for older accounts whose notice gives the pay-date NAV', async () => {
    const api = mockApi();
    const real = api.fund.bind(api);
    vi.spyOn(api, 'fund').mockImplementation(async (c) => {
      const f = await real(c);
      const d = f.perfs.DMA112!.dist!;
      return { ...f, perfs: { ...f.perfs, DMA112: { ...f.perfs.DMA112!, dist: { ...d, baseNav: 6.75, amount: 0.025, navBasis: 'payDate' } } } };
    });
    renderAt('/fund/DMA112', api);
    expect(await screen.findByText(/÷ 撥回日淨值 6.75，依撥回金額 ÷ 撥回日淨值換算/)).toBeTruthy();
    expect(screen.getByText('0.370%')).toBeTruthy();
  });

  it('shows NAV, distribution, perf summary, recent NAVs, settings and the official link', async () => {
    renderAt('/fund/DMA112', noTrend());
    expect(await screen.findByRole('heading', { name: '貝萊德-趨勢得利' })).toBeTruthy();
    expect(screen.getByText('DMA112 月撥現｜DMA113 轉投入｜美元｜RR3')).toBeTruthy();
    expect(screen.getByText('2027/01/04')).toBeTruthy(); // 下一次基準日
    expect(screen.getByText('規則：每月第一個資產評價日')).toBeTruthy();
    // DMA112 是聚焦帳戶：帳戶基本資料收在標示子頁（另有測試），這裡是標示摘要卡
    expect(screen.getAllByRole('link', { name: /顯示全部/ }).some((a) => a.getAttribute('href') === '/fund/DMA112/label')).toBe(true);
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
    expect(await screen.findByText(/以往之投資績效不保證未來之投資收益/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/個人整理|非官方/);
  });

  it('profile page lists every field, puts a note under the first field that cites it and its table as-is', async () => {
    renderAt('/fund/DMA112/profile');
    expect(await screen.findByRole('heading', { level: 1, name: '帳戶基本資料' })).toBeTruthy();
    const labels = [...document.querySelectorAll('.profile-field > .label-sm:first-child')].map((x) => x.textContent);
    expect(labels.slice(0, 4)).toEqual(['受委託投資管理公司', '成立日期', '經理人', '投資類型']);
    expect(screen.getAllByText(/^註 3：基準日為每月第一個資產評價日/).length).toBe(1);
    expect(screen.getByText('見註 3')).toBeTruthy();
    const cells = [...document.querySelectorAll('.note-table tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent));
    expect(cells).toEqual([['適用時點', '2023 年 10 月 2 日起'], ['每單位資產提減 ( 撥回 ) 年率', 'NAV < 8：不撥回', '8 ≦ NAV < 10.5：5.0%']]);
    expect(screen.getByRole('link', { name: 'PDF' }).getAttribute('href')).toMatch(/112-113\.pdf$/);
  });

  it('says data is pending, and a whole-product fund offers removal from the product instead of 取消訂閱', async () => {
    renderAt('/fund/DMA118');
    expect(await screen.findByText(/績效資料準備中/)).toBeTruthy();
    expect(screen.getByText('撥回資料準備中。')).toBeTruthy();
    expect(await screen.findByText('已訂閱整個商品')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '取消訂閱' })).toBeNull();
    expect(screen.getByText(/整個「豐收富利」訂閱的一部分/)).toBeTruthy();
  });

  it('removes a fund covered by a whole product from the fund page, and 訂閱 adds it back', async () => {
    const api = mockApi();
    const put = vi.spyOn(api, 'putSubs');
    renderAt('/fund/DMA118', api);
    expect(await screen.findByText('已訂閱整個商品')).toBeTruthy();
    expect(screen.getByText(/移除後「豐收富利」照樣訂閱/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '從「豐收富利」移除這檔' })));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113', 'DMA128', 'DMA129'], series: ['豐收富利'], placement: {}, excluded: { 豐收富利: ['DMA118', 'DMA119'] } });
    const on = await screen.findByRole('button', { name: '訂閱' });
    await act(async () => fireEvent.click(on));
    // 只加回商品，不另記單檔（不然取消整個商品時會留下來）
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113', 'DMA128', 'DMA129'], series: ['豐收富利'], placement: {}, excluded: {} });
  });

  it('unsubscribes and subscribes the whole group', async () => {
    const api = mockApi();
    const put = vi.spyOn(api, 'putSubs');
    renderAt('/fund/DMA112', api);
    const off = await screen.findByRole('button', { name: '取消訂閱' });
    await act(async () => fireEvent.click(off));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA128', 'DMA129'], series: ['豐收富利'], placement: {}, excluded: {} });
    const on = await screen.findByRole('button', { name: '訂閱' });
    await act(async () => fireEvent.click(on));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA128', 'DMA129', 'DMA112', 'DMA113'], series: ['豐收富利'], placement: {}, excluded: {} });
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

  it('NAV page lists the recent days, newest first, when there is no full history', async () => {
    renderAt('/fund/DMA112/nav', noTrend());
    expect(await screen.findByText('共 6 筆')).toBeTruthy();
    const dates = [...document.querySelectorAll('.table tbody th')].map((x) => x.textContent);
    expect(dates[0]).toBe('2026/12/12');
    expect(dates.at(-1)).toBe('2026/12/05');
    expect(screen.queryByRole('button', { name: /顯示更多/ })).toBeNull();
    expect(screen.getByText('從上線日起每天記錄 DMA112 的淨值。')).toBeTruthy();
  });

  it('NAV page shows every day since inception, 60 rows at a time', async () => {
    const { mockFund } = await import('../src/lib/mock');
    const total = mockFund('DMA112').trend!.dates.length;
    renderAt('/fund/DMA112/nav');
    expect(await screen.findByText(`共 ${total} 筆`)).toBeTruthy();
    const dates = () => [...document.querySelectorAll('.table tbody th')].map((x) => x.textContent);
    expect(dates()).toHaveLength(60);
    expect(dates()[0]).toBe('2026/12/12');
    expect(document.querySelector('.table tbody td.strong')!.textContent).toBe('10.12');
    fireEvent.click(screen.getByRole('button', { name: `顯示更多（還有 ${total - 60} 筆）` }));
    expect(dates()).toHaveLength(120);
    expect(screen.getByText('從成立日起的每日淨值（DMA112）。')).toBeTruthy();
  });

  it('settings page picks which product block the fund goes under', async () => {
    const api = mockApi();
    const put = vi.spyOn(api, 'putSubs');
    renderAt('/fund/DMA112/settings', api);
    const radio = await screen.findByRole('radio', { name: '好利成彰' });
    await waitFor(() => expect((screen.getByRole('radio', { name: /鑫動100/ }) as HTMLInputElement).checked).toBe(true));
    await act(async () => fireEvent.click(radio));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113', 'DMA128', 'DMA129'], series: ['豐收富利'], placement: { DMA112: '好利成彰' }, excluded: {} });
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
    const me = { codes: ['DMA118', 'DMA119'], series: ['豐收富利'], placement: {}, groups: [], alerts: [], hits: [] };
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
    renderAt('/fund/DMA112', noTrend());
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

describe('搜尋 helpers', () => {
  it('matches names, codes, managers and products, one row per group', async () => {
    const { searchFunds, normalize, rowState, toggleFund, toggleProduct } = await import('../src/lib/search');
    const { MOCK_FUNDS } = await import('../src/lib/mock');
    const codes = (q: string) => searchFunds(MOCK_FUNDS, q).map((f) => f.code);
    expect(normalize('ＤＭＡ　１１２')).toBe('dma112');
    expect(codes('趨勢')).toEqual(['DMA070', 'DMA112', 'DMA116']);
    expect(codes('dma 113')).toEqual(['DMA112']);
    expect(codes('113')).toEqual(['DMA112']);
    expect(codes('1')).toEqual([]); // 一位數只比對 DMA001
    expect(codes('中國信託')).toEqual(['DMA118', 'DMA128']);
    expect(codes('價值大師')).toEqual(['DMA128']);
    expect(codes('')).toEqual([]);
    const f = MOCK_FUNDS.funds.find((x) => x.code === 'DMA112')!;
    const me = { codes: [], series: ['好利成彰'], placement: {}, groups: [], alerts: [], hits: [] };
    expect(rowState(me, f, MOCK_FUNDS.series)).toBe('whole');
    expect(rowState({ ...me, series: [], codes: ['DMA113'] }, f, MOCK_FUNDS.series)).toBe('single');
    expect(toggleFund({ ...me, series: [] }, f, true).codes).toEqual(['DMA112', 'DMA113']);
    expect(toggleFund({ ...me, codes: ['DMA112', 'DMA113', 'DMA128'], placement: { DMA112: '好利成彰' } }, f, false)).toMatchObject({ codes: ['DMA128'], placement: {} });
    expect(toggleProduct(me, '好利成彰', false).series).toEqual([]);
    // 從整個商品移除過的，搜尋頁按訂閱只加回商品，不另記單檔
    const removed = { ...me, excluded: { 好利成彰: ['DMA112', 'DMA113'] } };
    expect(toggleFund(removed, f, true)).toMatchObject({ codes: [], excluded: {} });
  });

  it('加回 under one product leaves an overlapping product alone', async () => {
    const { addBack } = await import('../src/lib/subs');
    const b = { codes: [], series: ['A', 'B'], placement: {}, excluded: { A: ['DMA112', 'DMA113'], B: ['DMA112', 'DMA113', 'DMA128'] } };
    expect(addBack(b, ['DMA112', 'DMA113'], 'A').excluded).toEqual({ B: ['DMA112', 'DMA113', 'DMA128'] });
    expect(addBack(b, ['DMA112', 'DMA113']).excluded).toEqual({ B: ['DMA128'] });
  });
});

describe('搜尋訂閱', () => {
  it('searches, subscribes a whole group, and keeps the query in the URL', async () => {
    const api = mockApi({ codes: [], series: [], placement: {} });
    const put = vi.spyOn(api, 'putSubs');
    renderAt('/search', api);
    expect(await screen.findByRole('heading', { name: '依商品訂閱' })).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: '搜尋帳戶或商品' }), { target: { value: '趨勢得利' } });
    expect(await screen.findByRole('heading', { name: '「趨勢得利」的結果' })).toBeTruthy();
    expect(screen.getByText('DMA112／113｜鑫動100')).toBeTruthy();
    const btn = await screen.findByRole('button', { name: '訂閱 貝萊德-趨勢得利' });
    await act(async () => fireEvent.click(btn));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113'], series: [], placement: {}, excluded: {} });
    const off = await screen.findByRole('button', { name: '已訂閱 貝萊德-趨勢得利，按一下取消' });
    await act(async () => fireEvent.click(off));
    expect(put).toHaveBeenLastCalledWith({ codes: [], series: [], placement: {}, excluded: {} });
    expect(screen.getByRole('link', { name: /貝萊德-趨勢得利/ }).getAttribute('href')).toBe('/fund/DMA112');
    expect(document.body.textContent).not.toMatch(/個人整理|非官方/);
  });

  it('finds products by name: a 商品 section with 訂閱整個, its funds, and tapping opens the product', async () => {
    const api = mockApi({ codes: [], series: [], placement: {} });
    const put = vi.spyOn(api, 'putSubs');
    renderAt('/search', api);
    await screen.findByRole('heading', { name: '依商品訂閱' });
    fireEvent.change(screen.getByRole('searchbox', { name: '搜尋帳戶或商品' }), { target: { value: '好利' } });
    expect(await screen.findByRole('heading', { name: '商品' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '依商品訂閱' })).toBeNull();
    expect(screen.getByRole('link', { name: /貝萊德-趨勢得利/ })).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '訂閱整個好利成彰' })));
    expect(put).toHaveBeenLastCalledWith({ codes: [], series: ['好利成彰'], placement: {}, excluded: {} });
    fireEvent.click(screen.getByRole('link', { name: /^好利成彰/ }));
    expect(await screen.findByRole('heading', { name: '好利成彰' })).toBeTruthy();
    expect(screen.getByText('全部商品')).toBeTruthy();
  });

  it('matches funds by the product list even when a fund lacks that product in its own series', async () => {
    const { searchFunds, searchProducts } = await import('../src/lib/search');
    const { MOCK_FUNDS } = await import('../src/lib/mock');
    const data = { ...MOCK_FUNDS, funds: MOCK_FUNDS.funds.map((f) => ({ ...f, series: [] })) };
    expect(searchFunds(data, '好利成彰').map((f) => f.code)).toEqual(['DMA112']);
    expect(searchProducts(data, '豐收').map((x) => x.name)).toEqual(['豐收富利']);
    expect(searchProducts(data, '112')).toEqual([]);
  });

  it('the fund page of a whole-product fund can cancel the whole product, no confirm', async () => {
    const api = mockApi();
    const put = vi.spyOn(api, 'putSubs');
    renderAt('/fund/DMA118', api);
    expect(await screen.findByText('已訂閱整個商品')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '取消訂閱整個「豐收富利」' })));
    expect(put).toHaveBeenLastCalledWith({ codes: ['DMA112', 'DMA113', 'DMA128', 'DMA129'], series: [], placement: {}, excluded: {} });
  });

  it('subscribes a whole complete product; others can only be browsed', async () => {
    const api = mockApi({ codes: [], series: [], placement: {} });
    const put = vi.spyOn(api, 'putSubs');
    renderAt('/search', api);
    const all = await screen.findByRole('button', { name: '訂閱整個好利成彰' });
    expect(screen.queryByRole('button', { name: '訂閱整個價值大師' })).toBeNull();
    expect(screen.getAllByText('1 個帳戶・逐檔訂閱').length).toBe(2); // 價值大師、鑫動100
    await act(async () => fireEvent.click(all));
    expect(put).toHaveBeenLastCalledWith({ codes: [], series: ['好利成彰'], placement: {}, excluded: {} });
    expect(await screen.findByRole('button', { name: '已訂閱整個好利成彰，按一下取消' })).toBeTruthy();
  });

  it('browses one product and shows funds covered by a whole subscription as subscribed', async () => {
    renderAt('/search?p=豐收富利', mockApi());
    expect(await screen.findByRole('heading', { name: '豐收富利' })).toBeTruthy();
    expect(screen.getByText('4 個帳戶')).toBeTruthy();
    expect(screen.getByText('DMA070／071｜豐收富利・不提供新契約')).toBeTruthy();
    expect(await screen.findByLabelText('中信-豐收富利3 AB雙核心 已因整個商品訂閱')).toBeTruthy();
    expect(screen.getByRole('link', { name: /全部商品/ }).getAttribute('href')).toBe('/search');
  });

  it('fund page opened from search goes back to search', async () => {
    render(
      <AppProvider api={mockApi()}>
        <MemoryRouter initialEntries={[{ pathname: '/fund/DMA112', state: { from: '/search?q=趨勢', label: '搜尋訂閱' } }]}>
          <Routes_ />
        </MemoryRouter>
      </AppProvider>,
    );
    const back = await screen.findByRole('link', { name: '搜尋訂閱' });
    expect(back.getAttribute('href')).toBe('/search?q=趨勢');
    fireEvent.click(screen.getAllByRole('link', { name: /顯示全部/ })[0]);
    expect((await screen.findByRole('link', { name: /貝萊德-趨勢得利/ })).getAttribute('href')).toBe('/fund/DMA112');
    fireEvent.click(screen.getByRole('link', { name: /貝萊德-趨勢得利/ }));
    expect((await screen.findByRole('link', { name: '搜尋訂閱' })).getAttribute('href')).toBe('/search?q=趨勢');
  });
});

describe('搜尋訂閱 審查修正', () => {
  it('switching 撥回方式 keeps the way back to search', async () => {
    render(
      <AppProvider api={noTrend()}>
        <MemoryRouter initialEntries={[{ pathname: '/fund/DMA112', state: { from: '/search?q=趨勢', label: '搜尋訂閱' } }]}>
          <Routes_ />
        </MemoryRouter>
      </AppProvider>,
    );
    fireEvent.click(await screen.findByRole('radio', { name: '轉投入' }));
    await screen.findAllByText('+4.58%');
    expect(screen.getByRole('link', { name: '搜尋訂閱' }).getAttribute('href')).toBe('/search?q=趨勢');
  });

  it('a just-typed query is used for the way back, and blank input shows no empty result', async () => {
    renderAt('/search');
    const box = await screen.findByRole('searchbox', { name: '搜尋帳戶或商品' });
    fireEvent.change(box, { target: { value: '   ' } });
    expect(screen.queryByText(/的結果/)).toBeNull();
    fireEvent.change(box, { target: { value: '趨勢得利' } });
    fireEvent.click(await screen.findByRole('link', { name: /貝萊德-趨勢得利/ }));
    expect((await screen.findByRole('link', { name: '搜尋訂閱' })).getAttribute('href')).toBe('/search?q=%E8%B6%A8%E5%8B%A2%E5%BE%97%E5%88%A9');
  });

  it('says so when subscriptions cannot be read, but still lists funds', async () => {
    const api = mockApi();
    api.me = async () => {
      throw new Error('401');
    };
    renderAt('/search?q=趨勢', api);
    expect(await screen.findByText(/讀不到你的訂閱狀態/)).toBeTruthy();
    expect(await screen.findByText('貝萊德-趨勢得利')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /訂閱/ })).toBeNull();
  });

  it('heads() always returns the first code of each group, sorted', async () => {
    const { heads } = await import('../src/lib/search');
    const { MOCK_FUNDS } = await import('../src/lib/mock');
    expect(heads([...MOCK_FUNDS.funds].reverse()).map((f) => f.code)).toEqual(['DMA070', 'DMA112', 'DMA114', 'DMA116', 'DMA118', 'DMA128']);
  });
});

describe('到價提醒', () => {
  it('pins unread alerts on 我的標的 and clears them only on 知道了', async () => {
    const api = mockApi(undefined, { hits: MOCK_HITS });
    const clear = vi.spyOn(api, 'clearHits');
    renderAt('/', api);
    const card = await screen.findByRole('region', { name: '到價提醒' });
    expect(card.textContent).toContain('摩根-豐收富利PLUS(DMA114/115) 2026/12/12 淨值 9.48，低於你設的 9.5。');
    expect(clear).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '知道了' })));
    expect(clear).toHaveBeenCalledWith(['DMA114:navBelow@2026/12/12']);
    expect(screen.queryByRole('region', { name: '到價提醒' })).toBeNull();
  });

  it('shows no alert card without hits', async () => {
    renderAt('/');
    await screen.findByText('豐收富利');
    expect(screen.queryByRole('region', { name: '到價提醒' })).toBeNull();
  });

  it('fund page shows the current thresholds, also for funds not subscribed', async () => {
    renderAt('/fund/DMA118', mockApi({ codes: [], series: [], placement: {} }, { alerts: [{ code: 'DMA118', type: 'navAbove', threshold: 10, armed: true }] }));
    const row = await screen.findByRole('link', { name: /到價提醒/ });
    expect(row.textContent).toContain('高於 10');
    expect(row.getAttribute('href')).toBe('/fund/DMA118/settings');
    expect(screen.queryByRole('button', { name: '取消訂閱' })).toBeNull();
  });

  it('saves thresholds from the settings page on the group head, and validates input', async () => {
    const api = mockApi(undefined, { alerts: [] });
    const put = vi.spyOn(api, 'putAlert');
    renderAt('/fund/DMA113/settings', api);
    const form = await screen.findByRole('form', { name: '到價提醒' });
    expect(form.textContent).toContain('DMA112、DMA113 是同一個淨值');
    const [above, below] = screen.getAllByRole('textbox') as HTMLInputElement[];
    fireEvent.change(above, { target: { value: '9' } });
    fireEvent.change(below, { target: { value: '9.5' } });
    fireEvent.click(screen.getByRole('button', { name: '儲存提醒' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '「高於」要比「低於」大');
    expect(put).not.toHaveBeenCalled();
    fireEvent.change(above, { target: { value: '10.5' } });
    fireEvent.change(below, { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: '儲存提醒' }));
    expect((await screen.findByRole('alert')).textContent).toContain('「低於」請填大於 0 的數字');
    fireEvent.change(below, { target: { value: '' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '儲存提醒' })));
    expect(put).toHaveBeenCalledWith('DMA113', { above: 10.5, below: null });
    expect(await screen.findByText('已儲存提醒。')).toBeTruthy();
    expect(screen.getByText(/不會主動推播/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/個人整理|非官方/);
  });
});

describe('分享圖卡', () => {
  const renderShare = (path: string, api = mockApi(), platform: Platform = mockPlatform()) =>
    render(
      <AppProvider api={api} platform={platform}>
        <MemoryRouter initialEntries={[path]}>
          <Routes_ />
        </MemoryRouter>
      </AppProvider>,
    );

  it('fund page links to the share page', async () => {
    renderAt('/fund/DMA112');
    expect((await screen.findByRole('link', { name: '產生分享圖卡' })).getAttribute('href')).toBe('/fund/DMA112/share');
  });

  it('previews the card, toggles content and sends the card plus the fixed disclaimer', async () => {
    const api = mockApi();
    const card = vi.spyOn(api, 'card');
    const platform = mockPlatform();
    renderShare('/fund/DMA112/share', api, platform);
    expect(await screen.findByRole('img', { name: '貝萊德-趨勢得利 分享圖卡' })).toBeTruthy();
    expect(card).toHaveBeenLastCalledWith('DMA112', { dist: true, perf: true, trend: false });
    expect(await screen.findByText(/傳送時會一起送出這則警語訊息/)).toBeTruthy();
    const dist = screen.getByRole('switch', { name: /顯示當次撥回/ }) as HTMLInputElement;
    expect(dist.checked).toBe(true);
    fireEvent.click(dist);
    await waitFor(() => expect(card).toHaveBeenLastCalledWith('DMA112', { dist: false, perf: true, trend: false }));
    const send = await screen.findByRole('button', { name: '傳給 LINE 好友' });
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    await act(async () => fireEvent.click(send));
    expect(platform.log).toHaveLength(1);
    const [img, text] = platform.log[0] as any[];
    expect(img.type).toBe('image');
    expect(img.originalContentUrl).toBe(img.previewImageUrl);
    expect(text).toEqual({ type: 'text', text: expect.stringContaining('以往之投資績效不保證未來之投資收益') });
    expect(await screen.findByText('已傳送圖卡和警語。')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/個人整理|非官方/);
  });

  it.each([
    ['sent', async () => 'sent' as const, 1],
    ['cancelled', async () => 'cancelled' as const, 0],
    ['failed', async () => Promise.reject(new Error('x')), 0],
  ])('counts only successful shares (%s), and a failed count does not affect the user', async (kind, share, times) => {
    const api = mockApi();
    const shareSent = vi.spyOn(api, 'shareSent').mockRejectedValue(new Error('統計失敗'));
    renderShare('/fund/DMA112/share', api, { ...mockPlatform(), share });
    const send = (await screen.findByRole('button', { name: '傳給 LINE 好友' })) as HTMLButtonElement;
    await waitFor(() => expect(send.disabled).toBe(false));
    await act(async () => fireEvent.click(send));
    expect(shareSent).toHaveBeenCalledTimes(times);
    expect(!!screen.queryByText('已傳送圖卡和警語。')).toBe(kind === 'sent');
    expect(!!screen.queryByText(/沒有傳送成功/)).toBe(kind === 'failed');
  });

  it('asks to update LINE when shareTargetPicker is unavailable, and disables switches without data', async () => {
    const platform = { ...mockPlatform(), canShare: () => false };
    renderShare('/fund/DMA118/share', mockApi(), platform);
    expect(await screen.findByRole('button', { name: '請更新 LINE 後再分享' })).toBeTruthy();
    await waitFor(() => expect((screen.getByRole('switch', { name: /顯示當次撥回/ }) as HTMLInputElement).disabled).toBe(true));
    expect(screen.getAllByText('還沒有資料')).toHaveLength(2);
    expect((screen.getByRole('switch', { name: /加上一年績效圖/ }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('未滿一年或資料不足')).toBeTruthy();
  });

  it('chart switch is off by default, turns on one-year returns with it, and goes off with them', async () => {
    const api = mockApi();
    const card = vi.spyOn(api, 'card');
    renderShare('/fund/DMA112/share', api);
    const sw = (name: RegExp) => screen.getByRole('switch', { name }) as HTMLInputElement;
    await screen.findByRole('img', { name: /分享圖卡/ });
    expect(sw(/加上一年績效圖/).checked).toBe(false);
    fireEvent.click(sw(/顯示一年報酬/));
    fireEvent.click(sw(/加上一年績效圖/));
    await waitFor(() => expect(card).toHaveBeenLastCalledWith('DMA112', { dist: true, perf: true, trend: true }));
    await waitFor(() => expect(screen.getByRole('img', { name: /分享圖卡/ }).getAttribute('height')).toBe('1620'));
    fireEvent.click(sw(/顯示一年報酬/));
    await waitFor(() => expect(card).toHaveBeenLastCalledWith('DMA112', { dist: true, perf: false, trend: false }));
  });

  it('locks send/save while a toggled card is rendering, and hides the old image when it fails', async () => {
    const api = mockApi();
    const real = api.card.bind(api);
    let release!: (fail: boolean) => void;
    vi.spyOn(api, 'card').mockImplementation(async (code, o) => {
      if (o.dist) return real(code, o);
      const fail = await new Promise<boolean>((r) => (release = r));
      if (fail) throw new Error('圖卡產生失敗');
      return real(code, o);
    });
    renderShare('/fund/DMA112/share', api, mockPlatform());
    const send = (await screen.findByRole('button', { name: '傳給 LINE 好友' })) as HTMLButtonElement;
    const save = screen.getByRole('button', { name: '儲存圖片' }) as HTMLButtonElement;
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(screen.getByRole('switch', { name: /顯示當次撥回/ }));
    await waitFor(() => expect(send.disabled).toBe(true));
    expect(save.disabled).toBe(true);
    await act(async () => release(true));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('img', { name: /分享圖卡/ })).toBeNull();
    expect(send.disabled).toBe(true);
    expect(save.disabled).toBe(true);
  });

  it('closes the save viewer with Escape or a tap on the backdrop', async () => {
    renderShare('/fund/DMA112/share', mockApi(), mockPlatform());
    const save = await screen.findByRole('button', { name: '儲存圖片' });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(save);
    fireEvent.click(screen.getByRole('dialog'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('save shows the full image with a long-press hint and an external-browser option', async () => {
    const platform = mockPlatform();
    const open = vi.spyOn(platform, 'openExternal').mockImplementation(() => {});
    renderShare('/fund/DMA112/share', mockApi(), platform);
    const save = await screen.findByRole('button', { name: '儲存圖片' });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);
    expect(screen.getByRole('dialog', { name: '儲存圖片' })).toBeTruthy();
    expect(screen.getByText(/長按圖片即可儲存/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '用外部瀏覽器開啟' }));
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/^data:image\/svg/));
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('聚焦標的', () => {
  it('filter helpers: badges are AND, spice is one level, unknown values are dropped', () => {
    const f = readFilter(new URLSearchParams('b=風控機制,不存在,風控機制&s=大辣'), MOCK_FOCUS.badges);
    expect(f).toEqual({ badges: ['風控機制'], spice: '大辣' });
    expect(filterLabels(MOCK_FOCUS.labels, f).map((l) => l.account)).toEqual(['DMA083']);
    expect(filterLabels(MOCK_FOCUS.labels, { badges: ['風控機制', 'ETF 組合'], spice: null }).map((l) => l.account)).toEqual(['DMA112']);
    expect(readFilter(new URLSearchParams('s=超辣'), MOCK_FOCUS.badges).spice).toBeNull();
    expect(MOCK_FOCUS.spiceLevels.map((l) => spiceRange(MOCK_FOCUS.spiceLevels, l.spice))).toEqual(['7% 以下', '7–10%', '10–18%', '18% 以上']);
  });

  it('lists focus cards with spice, badges (是／否), risks and a link to the full label', async () => {
    renderAt('/focus');
    expect(await screen.findByRole('heading', { name: '貝萊德趨勢得利' })).toBeTruthy();
    expect(screen.getByText(/資料截至 2026\/11\/28 月報/)).toBeTruthy();
    expect(screen.getByText('共 2 檔')).toBeTruthy();
    const card = screen.getByRole('article', { name: '台新台灣金贊' });
    expect(card.querySelector('[aria-label="台股：是"]')).toBeTruthy();
    expect(card.querySelector('[aria-label="美元計價：否"]')).toBeTruthy();
    expect(card.querySelector('[aria-label="辣度：大辣，一年波動 33.4%"]')).toBeTruthy();
    expect(card.textContent).toContain('DMA083／084／127');
    expect(card.textContent).toContain('台股集中');
    expect(card.querySelector('a[href="/fund/DMA083/label"]')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: '頁面' })).toBeTruthy();
    expect(screen.getByText('標示怎麼看？')).toBeTruthy();
  });

  it('filters by badges and spice, keeps them in the URL, and can clear them', async () => {
    renderAt('/focus');
    await screen.findByRole('heading', { name: '貝萊德趨勢得利' });
    fireEvent.click(screen.getByRole('button', { name: 'ETF 組合' }));
    expect(screen.getByText('符合 1 檔，共 2 檔')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '台新台灣金贊' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '大辣' }));
    expect(screen.getByText('符合 0 檔，共 2 檔')).toBeTruthy();
    expect(screen.getByText(/沒有同時符合/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '清除篩選' }));
    expect(screen.getByText('共 2 檔')).toBeTruthy();
    cleanup();
    renderAt('/focus?b=台股&s=大辣');
    expect(await screen.findByRole('heading', { name: '台新台灣金贊' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '貝萊德趨勢得利' })).toBeNull();
    expect(screen.getByRole('button', { name: '台股' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('shows an empty state before any monthly report is read', async () => {
    renderAt('/focus', mockApi(undefined, { focus: { ...MOCK_FOCUS, reportDate: null, labels: [] } }));
    expect(await screen.findByText(/聚焦標的的標示準備中/)).toBeTruthy();
  });

  it('fund page shows a label summary and folds 帳戶基本資料 into the label page', async () => {
    renderAt('/fund/DMA112');
    const sec = await screen.findByRole('region', { name: '類全委標示' });
    expect(sec.textContent).toContain('過敏原');
    expect(sec.textContent).toContain('撥回可能含本金');
    expect(sec.querySelector('a[href="/fund/DMA112/label"]')).toBeTruthy();
    // 聚焦帳戶沒有獨立的帳戶基本資料卡
    expect(screen.queryByRole('region', { name: '帳戶基本資料' })).toBeNull();
    cleanup();
    renderAt('/fund/DMA112/label');
    const label = await screen.findByRole('region', { name: '類全委標示' });
    for (const k of ['品名', '代號', '製造商', '產地', '淨重', '成份表', '辣度', '料理方式', '保存方式', '撥回方式', '過敏原', '標示日期']) expect(label.textContent).toContain(k);
    expect(label.textContent).toContain('依月報圓餅圖估算');
    expect(label.textContent).toContain('恆溫：目標年化波動率10%');
    expect(screen.getByText('帳戶基本資料（正式版）')).toBeTruthy();
    expect(screen.getByText('內容同上方標示，這裡是官方用語原文。')).toBeTruthy();
    // 從我的標的直接進來的人也看得到說明
    expect(screen.getByText('標示怎麼看？')).toBeTruthy();
    expect(screen.getByText('標示只描述帳戶裡有什麼，不代表績效好壞。')).toBeTruthy();
    expect(screen.getByRole('list', { name: '特色' }).querySelectorAll('li').length).toBe(8);
    expect(screen.getByText('貝萊德證券投資信託股份有限公司')).toBeTruthy();
    expect(screen.getByRole('link', { name: /全部欄位與註/ }).getAttribute('href')).toBe('/fund/DMA112/profile');
  });

  it('label page lists 淨重 per code when an account has two or more codes (比爾 2026/12/17)', async () => {
    const api = mockApi();
    const base = api.fund;
    api.fund = async (c) => ({ ...(await base(c)), label: MOCK_LABELS[1] });
    renderAt('/fund/DMA112/label', api);
    const label = await screen.findByRole('region', { name: '類全委標示' });
    expect(label.textContent).toContain('4.78 億台幣(DMA083)');
    expect(label.textContent).toContain('6,774 萬台幣(DMA084)');
    expect(label.textContent).toContain('2.52 億台幣(DMA127)');
  });

  it('non-focus funds keep 帳戶基本資料 as a plain card and have no label', async () => {
    const api = mockApi();
    const base = api.fund;
    api.fund = async (c) => ({ ...(await base(c)), label: null });
    renderAt('/fund/DMA112', api);
    expect(await screen.findByRole('region', { name: '帳戶基本資料' })).toBeTruthy();
    expect(screen.getByText('貝萊德證券投資信託股份有限公司')).toBeTruthy();
    expect(screen.queryByRole('region', { name: '類全委標示' })).toBeNull();
  });
});

describe('警語只放最下方', () => {
  it('fund page shows the disclaimer once, in the footer, not again under the distribution card', async () => {
    const { container } = renderAt('/fund/DMA112');
    await screen.findByText('0.415%');
    expect(container.textContent!.split('撥回機制來源可能為本金').length).toBe(2);
    expect(container.querySelector('.disclaimer')!.textContent).toContain('撥回機制來源可能為本金');
  });
});

describe('績效走勢卡', () => {
  const withTrend = (trend: (t: NonNullable<import('../src/lib/types').FundDetail['trend']>) => import('../src/lib/types').FundDetail['trend']) => {
    const api = mockApi();
    return { ...api, fund: async (c: string) => { const f = await api.fund(c); return { ...f, trend: trend(f.trend!) }; } };
  };

  it('replaces the perf summary on backfilled funds, defaults to 1 year and matches the shared formula', async () => {
    const { mockFund } = await import('../src/lib/mock');
    const { seriesFor, trendData } = await import('../src/lib/trend');
    const { pct } = await import('../src/lib/fund');
    renderAt('/fund/DMA112');
    expect(await screen.findByRole('heading', { name: '績效走勢' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '績效' })).toBeNull();
    // 當次撥回仍是第一張卡
    const cards = [...document.querySelectorAll('section.card-sec')].map((x) => x.getAttribute('aria-label'));
    expect(cards.slice(0, 2)).toEqual(['當次撥回', '績效走勢']);
    const seg = screen.getByRole('group', { name: '區間' });
    expect([...seg.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['今年', '3 個月', '6 個月', '1 年', '2 年', '成立']);
    expect(screen.getByRole('button', { name: '1 年' }).getAttribute('aria-pressed')).toBe('true');
    const s = seriesFor(trendData(mockFund('DMA112'))!, '1y');
    const big = () => [...document.querySelectorAll('.trend-big b')].map((b) => b.textContent);
    expect(big()).toEqual([pct(s.at(-1)!.withDist), pct(s.at(-1)!.withoutDist)]);
    expect(screen.getByRole('img', { name: `含撥回 ${pct(s.at(-1)!.withDist)}，不含撥回 ${pct(s.at(-1)!.withoutDist)}` })).toBeTruthy();
    expect(screen.getByText(`${s[0].date} 至 2026/12/12`)).toBeTruthy();
    expect(screen.getByText('期間撥回')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /顯示全部/ })[0].getAttribute('href')).toBe('/fund/DMA112/perf');

    fireEvent.click(screen.getByRole('button', { name: '成立' }));
    expect(screen.getByText('2023/06/26 至 2026/12/12')).toBeTruthy();
    expect(screen.getByRole('button', { name: '成立' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('a finger shows the touched day until it lifts; a mouse shows the hovered day until it leaves', async () => {
    renderAt('/fund/DMA112');
    const svg = (await screen.findByRole('img', { name: /含撥回/ })) as unknown as SVGSVGElement;
    svg.getBoundingClientRect = () => ({ left: 0, width: 318, top: 0, height: 220, right: 318, bottom: 220, x: 0, y: 0, toJSON: () => ({}) });
    const capture = vi.fn();
    (svg as unknown as { setPointerCapture: (id: number) => void }).setPointerCapture = capture;
    const touch = { pointerType: 'touch', pointerId: 7 };
    // 手指：沒按著時移動不算；按下才顯示、拖出圖外仍跟著（capture）、放開回到期末
    fireEvent.pointerMove(svg, { ...touch, clientX: 100 });
    expect(screen.queryByText('當天淨值')).toBeNull();
    fireEvent.pointerDown(svg, { ...touch, clientX: 318 });
    expect(capture).toHaveBeenCalledWith(7);
    expect(screen.getByText('2026/12/12 淨值 10.12')).toBeTruthy();
    expect(screen.getByText('當天淨值')).toBeTruthy();
    expect(document.querySelectorAll('.trend-sel circle')).toHaveLength(2);
    fireEvent.pointerLeave(svg, touch);
    expect(screen.getByText('當天淨值')).toBeTruthy();
    fireEvent.pointerMove(svg, { ...touch, clientX: -50 });
    expect(screen.getByText(/^2025\/12\/12 淨值/)).toBeTruthy(); // 拖到圖外左邊 = 第一天
    fireEvent.pointerUp(svg, touch);
    expect(screen.queryByText('當天淨值')).toBeNull();
    fireEvent.pointerDown(svg, { ...touch, clientX: 200 });
    fireEvent.pointerCancel(svg, touch);
    expect(screen.queryByText('當天淨值')).toBeNull();
    // 滑鼠：移動就顯示、離開才回去
    const mouse = { pointerType: 'mouse' };
    fireEvent.pointerMove(svg, { ...mouse, clientX: 318 });
    expect(screen.getByText('當天淨值')).toBeTruthy();
    fireEvent.pointerUp(svg, mouse);
    expect(screen.getByText('當天淨值')).toBeTruthy();
    fireEvent.pointerLeave(svg, mouse);
    expect(screen.queryByText('當天淨值')).toBeNull();
  });

  it('has no 顯示全部 link while the official performance page has no figures', async () => {
    const api = mockApi();
    renderAt('/fund/DMA112', { ...api, fund: async (c: string) => ({ ...(await api.fund(c)), perf: null, perfs: { DMA112: null, DMA113: null } }) });
    expect(await screen.findByRole('heading', { name: '績效走勢' })).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /顯示全部/ }).some((a) => a.getAttribute('href')?.endsWith('/perf'))).toBe(false);
  });

  it('accumulation accounts show one 報酬率 line without distributions', async () => {
    renderAt('/fund/DMA112', withTrend((t) => ({ ...t, dists: [] })));
    expect(await screen.findByText('報酬率')).toBeTruthy();
    expect(screen.queryByText('不含撥回')).toBeNull();
    expect(screen.queryByText('期間撥回')).toBeNull();
    expect(document.querySelectorAll('.trend-chart path[stroke-dasharray]')).toHaveLength(0);
    expect(screen.getByRole('img', { name: /^報酬率 / })).toBeTruthy();
  });

  it('hides ranges the history does not cover, and falls back to the table without backfill', async () => {
    const { availableRanges, defaultRange, trendData } = await import('../src/lib/trend');
    const cut = (from: string) => (t: NonNullable<import('../src/lib/types').FundDetail['trend']>) => {
      const i = t.dates.findIndex((d) => d >= from);
      return { dates: t.dates.slice(i), navs: t.navs.slice(i), dists: t.dists.filter((d) => d.baseDate >= from) };
    };
    renderAt('/fund/DMA112', withTrend(cut('2026/05/01')));
    const seg = await screen.findByRole('group', { name: '區間' });
    expect([...seg.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['3 個月', '6 個月', '成立']); // 今年才成立：沒有去年底的淨值，不顯示「今年」
    expect(screen.getByRole('button', { name: '6 個月' }).getAttribute('aria-pressed')).toBe('true');
    expect(defaultRange(['ytd', '3m', 'all'])).toBe('3m');
    // 只有上線後幾天（沒回補）：沒有任何區間，維持績效表
    const f = { ...(await mockApi().fund('DMA112')) };
    expect(availableRanges(trendData({ ...f, trend: cut('2026/12/08')(f.trend!) }))).toEqual([]);
    expect(availableRanges(trendData({ ...f, trend: undefined }))).toEqual([]);
    // 3 個月前那天剛好有淨值：區間 2 點，可以畫
    const two = { dates: ['2026/09/12', '2026/12/12'], navs: [10, 10.1], dists: [] };
    expect(availableRanges(trendData({ ...f, trend: two }))).toEqual(['3m', 'all']);
    // 3 個月前那天休市：往前找最後一個淨值日（官網口徑），區間仍是 2 點
    expect(availableRanges(trendData({ ...f, trend: { ...two, dates: ['2026/09/11', '2026/12/12'] } }))).toEqual(['3m', 'all']);
    // 往前找不到期初（第一筆在 3 個月前那天之後）：不給按鈕
    expect(availableRanges(trendData({ ...f, trend: { ...two, dates: ['2026/09/13', '2026/12/12'] } }))).toEqual([]);
  });
});
