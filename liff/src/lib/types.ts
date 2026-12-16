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

export interface Me {
  codes: string[];
  series: string[];
  placement: Record<string, string>;
  groups: MyGroup[];
}

export interface Subs {
  codes: string[];
  series: string[];
  placement: Record<string, string>;
}
