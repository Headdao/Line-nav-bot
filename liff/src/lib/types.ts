/** 與後端 src/api/api.ts 的回應格式對應。 */
export interface Disclaimers {
  report: string;
  dist: string;
  page: string;
  share: string;
}

export interface AppConfig {
  disclaimers: Disclaimers;
  perfPeriods: string[];
  liffId: string | null;
}

export interface MyRow {
  codes: string[];
  name: string;
  nav: string;
  date: string;
  closed: boolean;
  /** 編輯模式可移除（整個商品的列移除時記進 excluded，2026/12/18 起都是 true） */
  removable: boolean;
}

export interface MyGroup {
  name: string;
  /** 整個商品訂閱 */
  whole: boolean;
  rows: MyRow[];
  /** 整個商品訂閱裡移除的標的（可加回） */
  excluded?: { codes: string[]; name: string }[];
}

export type AlertType = 'navAbove' | 'navBelow';

/** 一條到價提醒；code 是同組的組頭（例如 DMA118，不是 DMA119） */
export interface AlertItem {
  code: string;
  type: AlertType;
  threshold: number;
  armed: boolean;
}

/** 尚未看過的提醒觸發紀錄；text 是完整句子 */
export interface AlertHitView {
  id: string;
  code: string;
  type: AlertType;
  navDate: string;
  text: string;
}

export interface AlertSetting {
  above: number | null;
  below: number | null;
}

export interface Me {
  codes: string[];
  series: string[];
  placement: Record<string, string>;
  /** 整個商品訂閱裡移除的標的：商品 → 代號 */
  excluded?: Record<string, string[]>;
  groups: MyGroup[];
  alerts: AlertItem[];
  hits: AlertHitView[];
}

export interface Subs {
  codes: string[];
  series: string[];
  placement: Record<string, string>;
  excluded?: Record<string, string[]>;
}

/** snapshots/latest.perf 的一筆（SPEC §2.1）。數字是百分比，例如 4.61 = 4.61%。 */
export interface FundPerf {
  asOf: string;
  withDist: Record<string, number>;
  withoutDist: Record<string, number>;
  /**
   * 當次撥回：每單位金額、基準日、淨值、撥回率（百分比）。
   * navBasis：表上淨值是基準日淨值（baseDate）、撥回日淨值（payDate，舊帳戶，比爾 12/16 決定照官網）或我們的淨值紀錄（history）。
   */
  dist?: { amount: number; baseDate: string; baseNav?: number; rate?: number; navBasis?: 'baseDate' | 'payDate' | 'history'; currency?: string; frequency?: string };
  sourceUrl?: string;
}

export interface NavChange {
  prevDate: string;
  prev: number;
  diff: number;
  pct: number;
}

/** GET /api/funds/:code */
export interface FundDetail {
  code: string;
  /** 合併列示的同組代號 */
  group: string[];
  variants: { code: string; variant: string }[];
  name: string;
  rawName: string;
  manager?: string;
  currency?: string;
  variant: string;
  closed: boolean;
  series: string[];
  primarySeries: string;
  nav: string | null;
  date: string | null;
  /** 第一個是主要商品 */
  products: string[];
  navUrl: string;
  change: NavChange | null;
  /** 由新到舊，只有最近 90 筆（完整的在 trend） */
  history: { date: string; nav: number }[];
  /** 績效走勢（SPEC-v2 §3.14.4）：成立以來每日淨值（由舊到新）與撥回；舊版後端沒有 */
  trend?: { dates: string[]; navs: number[]; dists: { baseDate: string; payDate?: string | null; amount: number }[] };
  perf: FundPerf | null;
  perfs: Record<string, FundPerf | null>;
  /** 風險報酬等級，例如 RR3（計畫 PR 10）；沒有資料時 null */
  rr?: string | null;
  /** 撥回基準日規則與下一次日期（YYYY/MM/DD）；累積型或還沒資料時 null。規則認不出來時沒有 next。 */
  baseDate?: { code: string; rule: string; next?: string } | null;
  /** 帳戶基本資料（投資帳戶介紹 PDF + 帳戶頁）；還沒抓過時 null */
  profile?: FundProfile | null;
  /** 聚焦標的的類全委標示；不是聚焦帳戶時 null（帳戶基本資料改成一般卡片） */
  label?: FundLabel | null;
}

/** 投資帳戶介紹 PDF 引用的註（SPEC §2.7） */
export interface ProfileNote {
  text: string;
  tables?: { rows: string[][] }[];
  /** 引用這個註的欄位名，依 PDF 上的順序 */
  refBy: string[];
}

export interface FundProfile {
  /** 投資帳戶介紹 PDF 的欄位，依 PDF 上的順序；值保留原文（含「（註 3）」） */
  fields: Record<string, string>;
  notes: Record<string, ProfileNote>;
  /** 帳戶頁的欄位（受委託投資管理公司、成立日期、經理人等） */
  basic: Record<string, string>;
  distRule: string | null;
  sourceUrl: string | null;
  checkedAt: string;
}

/** GET /api/funds 的一檔 */
export interface FundSummary {
  code: string;
  group: string[];
  name: string;
  rawName: string;
  manager?: string;
  currency?: string;
  variant: string;
  closed: boolean;
  series: string[];
  primarySeries: string;
  nav: string | null;
  date: string | null;
}

export interface ProductInfo {
  name: string;
  /** 完整列出的商品才能整個訂閱（跟文字指令「訂閱 好利成彰」一致） */
  complete: boolean;
  codes: string[];
}

/** GET /api/funds */
export interface FundList {
  funds: FundSummary[];
  series: ProductInfo[];
}

/** 分享圖卡的開關；trend = 一年績效圖 */
export interface CardOptions {
  dist: boolean;
  perf: boolean;
  trend: boolean;
}

/** GET /api/me/cards/:code */
export interface CardResult {
  url: string;
  /** 這檔有沒有可印的撥回、一年報酬、一年績效圖（沒有時開關不能打開） */
  available: { dist: boolean; perf: boolean; trend: boolean };
  width: number;
  height: number;
}

/** 辣度（一年波動：不辣 7% 以下、小辣 7–10%、中辣 10–18%、大辣 18% 以上） */
export type Spice = '不辣' | '小辣' | '中辣' | '大辣';

/** 類全委標示（計畫 PR 12、SPEC §3.11）；與後端 src/core/label.ts 的 FundLabel 對應 */
export interface FundLabel {
  account: string;
  codes: string[];
  name: string;
  manager?: string;
  currency?: string;
  rr?: string;
  /** 淨重：規模（原幣別，億／萬） */
  aum?: string;
  /** 同帳戶有兩個以上代號時，各代號的規模（規模相同的代號併成一列） */
  aumByCode?: { codes: string[]; aum: string }[];
  reportDate: string;
  vol1y?: number;
  spice?: Spice;
  /** 成份表一行 */
  allocation: string;
  /** 配置由圓餅圖推得 */
  allocationEstimated: boolean;
  method: string;
  control: { kind: '恆溫' | '溫控' | '常溫'; note: string };
  distribution: string[];
  risks: string;
  badges: string[];
  capitalDistMonths?: number;
  pdfUrl: string;
  overridden: string[];
}

/** GET /api/focus */
export interface FocusData {
  /** 最新一份月報的日期；還沒有標示時 null */
  reportDate: string | null;
  labels: FundLabel[];
  /** 固定 8 個徽章，依顯示順序 */
  badges: string[];
  /** 每一級的一年波動上限（%）；最後一級 null */
  spiceLevels: { spice: Spice; max: number | null }[];
}
