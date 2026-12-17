import { BrowserRouter, Route, Routes } from 'react-router-dom';
import type { ApiClient } from './lib/api';
import type { Platform } from './lib/platform';
import { AppProvider } from './lib/context';
import { Focus } from './pages/Focus';
import { FundRoutes } from './pages/Fund';
import { Help } from './pages/Help';
import { Mine } from './pages/Mine';
import { NotFound } from './pages/Placeholder';
import { Search } from './pages/Search';

/** 路由用真正的網址（BrowserRouter），Android 返回鍵會回到上一頁；Firebase Hosting 把所有路徑導回 index.html。 */
export function Routes_() {
  return (
    <Routes>
      <Route path="/" element={<Mine />} />
      <Route path="/help" element={<Help />} />
      <Route path="/search" element={<Search />} />
      <Route path="/focus" element={<Focus />} />
      <Route path="/fund/:code/*" element={<FundRoutes />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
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
