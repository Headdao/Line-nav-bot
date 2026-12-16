import liff from '@line/liff';

export interface LiffSession {
  /** 每次呼叫都取最新的 ID token（過期時 LIFF SDK 會更新） */
  getIdToken(): string | null;
  /** 在 LINE 外開啟、或假資料模式 */
  mock: boolean;
}

/**
 * 初始化 LIFF。一定要在渲染路由之前完成：從 Rich Menu 開 https://liff.line.me/{id}/search 時，
 * LINE 先載入首頁並帶 liff.state，liff.init() 處理完才會把網址換成 /search。
 */
export async function initLiff(): Promise<LiffSession> {
  if (import.meta.env.VITE_MOCK === '1') return { getIdToken: () => null, mock: true };
  const liffId = import.meta.env.VITE_LIFF_ID as string | undefined;
  if (!liffId) throw new Error('缺少 VITE_LIFF_ID，請用 deploy/deploy-liff.sh 建置');
  await liff.init({ liffId });
  if (!liff.isLoggedIn()) {
    // LINE 內建瀏覽器會自動登入；外部瀏覽器才會走到這裡
    liff.login({ redirectUri: location.href });
    await new Promise(() => {}); // 等待導向
  }
  return { getIdToken: () => liff.getIDToken(), mock: false };
}
