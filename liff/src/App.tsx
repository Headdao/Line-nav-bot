import { useEffect, useRef } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ApiClient, LiffPage } from './lib/api';
import type { Platform } from './lib/platform';
import { AppProvider, useApp } from './lib/context';
import { Focus } from './pages/Focus';
import { FundRoutes } from './pages/Fund';
import { Help } from './pages/Help';
import { Mine } from './pages/Mine';
import { NotFound } from './pages/Placeholder';
import { Search } from './pages/Search';

/** 依網址路徑對應要統計的 LIFF 頁面分類；未知路徑回傳 undefined。 */
export function classifyLiffPage(pathname: string): LiffPage | undefined {
  const p = pathname.replace(/\/+$/, '') || '/';
  if (p === '/') return 'mine';
  if (p === '/search' || p.startsWith('/search/')) return 'search';
  if (p === '/focus' || p.startsWith('/focus/')) return 'focus';
  if (p === '/help' || p.startsWith('/help/')) return 'help';
  if (/^\/fund\/DMA\d{3}\/share$/i.test(p)) return 'share';
  if (/^\/fund\/DMA\d{3}(\/.*)?$/i.test(p)) return 'fund';
  return undefined;
}

/** 記錄瀏覽過的 LIFF 頁面；同一檔單檔頁與子頁間切換及 StrictMode 重跑不重複計數。 */
function PageTracker() {
  const { api } = useApp();
  const { pathname } = useLocation();
  const last = useRef<{ api: ApiClient; key: string } | null>(null);
  useEffect(() => {
    const page = classifyLiffPage(pathname);
    if (!page) return;
    const key = page === 'fund' ? `fund:${pathname.split('/')[2].toUpperCase()}` : page;
    if (last.current?.api === api && last.current.key === key) return;
    last.current = { api, key };
    api.pageView(page).catch(() => {});
  }, [api, pathname]);
  return null;
}

/** 路由用真正的網址（BrowserRouter），Android 返回鍵會回到上一頁；Firebase Hosting 把所有路徑導回 index.html。 */
export function Routes_() {
  return (
    <>
      <PageTracker />
      <Routes>
        <Route path="/" element={<Mine />} />
        <Route path="/help" element={<Help />} />
        <Route path="/search" element={<Search />} />
        <Route path="/focus" element={<Focus />} />
        <Route path="/fund/:code/*" element={<FundRoutes />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </>
  );
}

export function App({ api, platform }: { api: ApiClient; platform?: Platform }) {
  return (
    <AppProvider api={api} platform={platform}>
      <BrowserRouter>
        <Routes_ />
      </BrowserRouter>
    </AppProvider>
  );
}
