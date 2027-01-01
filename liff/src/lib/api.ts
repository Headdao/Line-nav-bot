import type { AlertItem, AlertSetting, AppConfig, CardOptions, CardResult, FocusData, FundDetail, FundList, Me, Subs } from './types';

export type LiffPage = 'mine' | 'search' | 'focus' | 'fund' | 'share' | 'help';

/** LIFF 頁面用到的後端呼叫；測試和本機開發可以換成假的。 */
export interface ApiClient {
  config(): Promise<AppConfig>;
  funds(): Promise<FundList>;
  fund(code: string): Promise<FundDetail>;
  /** 聚焦標的的類全委標示 */
  focus(): Promise<FocusData>;
  me(): Promise<Me>;
  putSubs(subs: Subs): Promise<Me>;
  opened(): Promise<void>;
  pageView(page: LiffPage): Promise<void>;
  /** 分享圖卡成功傳送後記一次（統計） */
  shareSent(): Promise<void>;
  card(code: string, opts: CardOptions): Promise<CardResult>;
  /** 設定一檔的高於／低於門檻；null = 不提醒 */
  putAlert(code: string, setting: AlertSetting): Promise<{ alerts: AlertItem[] }>;
  /** 按「知道了」後清除已顯示的提醒 */
  clearHits(ids: string[]): Promise<void>;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** 呼叫同網域的 /api（Firebase Hosting 轉到 Cloud Run）；個人資料帶 LIFF ID token。 */
export function httpApi(getIdToken: () => string | null): ApiClient {
  async function call<T>(method: string, path: string, body?: unknown, auth = false): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth) {
      const t = getIdToken();
      if (t) headers.Authorization = `Bearer ${t}`;
    }
    const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) {
      const msg = await res
        .json()
        .then((j) => (j as { error?: string }).error)
        .catch(() => undefined);
      throw new ApiError(res.status, msg ?? `連線錯誤（${res.status}）`);
    }
    return (res.status === 204 ? undefined : await res.json()) as T;
  }
  return {
    config: () => call('GET', '/api/config'),
    funds: () => call('GET', '/api/funds'),
    fund: (code) => call('GET', `/api/funds/${encodeURIComponent(code)}`),
    focus: () => call('GET', '/api/focus'),
    me: () => call('GET', '/api/me', undefined, true),
    putSubs: (subs) => call('PUT', '/api/me/subs', subs, true),
    opened: () => call('POST', '/api/me/opened', undefined, true),
    pageView: (page) => call('POST', '/api/me/page', { page }, true),
    shareSent: () => call('POST', '/api/me/share-sent', undefined, true),
    putAlert: (code, setting) => call('PUT', `/api/me/alerts/${encodeURIComponent(code)}`, setting, true),
    clearHits: (ids) => call('POST', '/api/me/alert-hits/clear', { ids }, true),
    card: (code, o) => call('GET', `/api/me/cards/${encodeURIComponent(code)}?dist=${o.dist ? 1 : 0}&perf=${o.perf ? 1 : 0}&trend=${o.trend ? 1 : 0}`, undefined, true),
  };
}
