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
    renderAt('/fund/DMA118');
    expect(screen.getByRole('heading', { name: '單檔頁' })).toBeTruthy();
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
