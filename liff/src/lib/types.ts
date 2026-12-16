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
  /** 單獨訂閱的列可在編輯模式移除；只因整個商品訂閱而出現的列不行 */
  removable: boolean;
}

export interface MyGroup {
  name: string;
  /** 整個商品訂閱 */
  whole: boolean;
  rows: MyRow[];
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
  groups: MyGroup[];
  alerts: AlertItem[];
  hits: AlertHitView[];
}

export interface Subs {
  codes: string[];
  series: string[];
  placement: Record<string, string>;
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
  /** 由新到舊 */
  history: { date: string; nav: number }[];
  perf: FundPerf | null;
  perfs: Record<string, FundPerf | null>;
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

/** GET /api/me/cards/:code */
export interface CardResult {
  url: string;
  /** 這檔有沒有可印的撥回、一年報酬（沒有時開關不能打開） */
  available: { dist: boolean; perf: boolean };
  width: number;
  height: number;
}
