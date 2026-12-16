import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ApiClient } from './api';
import { mockPlatform, type Platform } from './platform';
import type { AppConfig } from './types';

interface Ctx {
  api: ApiClient;
  config: AppConfig | null;
  platform: Platform;
}

const AppContext = createContext<Ctx | null>(null);

const defaultPlatform = mockPlatform();

export function AppProvider({ api, platform = defaultPlatform, children }: { api: ApiClient; platform?: Platform; children: ReactNode }) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const counted = useRef<ApiClient | null>(null);
  useEffect(() => {
    api.config().then(setConfig, () => setConfig(null));
    // 統計 LIFF 開啟次數，每次開啟只記一次（StrictMode 開發模式會跑兩次 effect）；失敗不影響使用
    if (counted.current !== api) {
      counted.current = api;
      api.opened().catch(() => {});
    }
  }, [api]);
  return <AppContext.Provider value={{ api, config, platform }}>{children}</AppContext.Provider>;
}

export function useApp(): Ctx {
  const c = useContext(AppContext);
  if (!c) throw new Error('useApp 需要包在 AppProvider 裡');
  return c;
}

/** 頁尾警語：設定還沒載入時不顯示，避免閃一下預設文字又換掉。 */
export function Disclaimer() {
  const { config } = useApp();
  return config ? <p className="disclaimer">{config.disclaimers.page}</p> : null;
}
