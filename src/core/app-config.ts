/**
 * Firestore config/app 的設定（SPEC §2.6）。警語不寫死在程式：比爾依檢核表填好後存在 config/app.disclaimers，
 * 沒有設定時才用這裡的預設值。
 *
 * 對外文字一律不寫「個人整理」「非官方」（比爾 2026/12/16）。
 */
export interface Disclaimers {
  /** 「淨值」速報、每日推播、單檔查詢的頁尾 */
  report: string;
  /** 單檔查詢附在撥回率下面的一行 */
  dist: string;
  /** LIFF 頁尾 */
  page: string;
  /** 分享圖卡的第二則訊息（公版警語） */
  share: string;
}

export interface AppConfig {
  disclaimers: Disclaimers;
  /** 績效期間的顯示順序（官網表頭原文）；PR 2 實測後依官網表頭調整 */
  perfPeriods: string[];
  liffId?: string;
  /** v2 正式上線（四格 Rich Menu 設為所有人預設）後才設為 true；新好友才收到新版歡迎訊息（計畫 PR 8、PR 13） */
  v2Launched: boolean;
}

/** 統一警語（比爾 2026/12/17 定稿）：速報頁尾、LIFF 頁尾用這段；分享圖卡用下面的 SHARE_DISCLAIMER */
export const UNIFIED_DISCLAIMER =
  '資料來源：法巴人壽官網與帳戶月報，僅供參考。投資帳戶之資產撥回機制來源可能為本金且撥回率或撥回金額非固定。投資帳戶具有一定的投資風險，客戶應選擇符合其投資風險屬性之投資標的。發行或管理機構以往之投資績效不保證未來之投資收益。';

const DIST_SENTENCE = '投資帳戶之資產撥回機制來源可能為本金且撥回率或撥回金額非固定。';

/** 分享圖卡第二則文字訊息：統一警語在撥回那句後面多一句（比爾 2027/01/02，檢核表 4.8） */
export const SHARE_DISCLAIMER = UNIFIED_DISCLAIMER.replace(DIST_SENTENCE, `${DIST_SENTENCE}資產撥回比率並不代表報酬率。`);

export const DEFAULT_APP_CONFIG: AppConfig = {
  disclaimers: {
    report: UNIFIED_DISCLAIMER,
    // 撥回率下面那一行取統一警語中撥回的那一句，整段已在同一則訊息／頁面的頁尾
    dist: DIST_SENTENCE,
    page: UNIFIED_DISCLAIMER,
    share: SHARE_DISCLAIMER,
  },
  perfPeriods: ['一個月', '一年', '成立以來'],
  v2Launched: false,
};

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** 把 Firestore 讀到的 config/app 補上預設值；格式不對的欄位用預設值。 */
export function resolveAppConfig(raw: unknown): AppConfig {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const d = (o.disclaimers && typeof o.disclaimers === 'object' ? o.disclaimers : {}) as Record<string, unknown>;
  const def = DEFAULT_APP_CONFIG.disclaimers;
  const periods = Array.isArray(o.perfPeriods) ? o.perfPeriods.filter((p: unknown): p is string => typeof p === 'string' && !!p.trim()) : [];
  return {
    disclaimers: {
      report: str(d.report) ?? def.report,
      dist: str(d.dist) ?? def.dist,
      page: str(d.page) ?? def.page,
      share: str(d.share) ?? def.share,
    },
    perfPeriods: periods.length ? periods : DEFAULT_APP_CONFIG.perfPeriods,
    ...(str(o.liffId) ? { liffId: str(o.liffId) } : {}),
    // 只認 true，避免字串 "false" 之類被當成開啟
    v2Launched: o.v2Launched === true,
  };
}
