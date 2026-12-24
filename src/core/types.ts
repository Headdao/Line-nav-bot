/** 保單商品設定：保單代號與顯示順序決定系列歸屬。 */
export interface ProductConfig {
  /** 官網保單代號，例如 UA0054 */
  code: string;
  /** 系列名稱覆寫；未提供時由保單全名自動清理 */
  seriesName?: string;
  /** 系列行首符號，預設 🔸 */
  emoji?: string;
  /** 完整列出：與其他保單重疊的標的也列在此系列，且可整個系列訂閱 */
  complete?: boolean;
}

/** 保單頁上的一個 DMA 帳戶（原始資料）。 */
export interface RawFund {
  code: string;
  currency: string;
  rawName: string;
}

export interface ProductPage {
  code: string;
  title: string;
  funds: RawFund[];
  /** 頁面上其他投資標的（一般基金、ETF 等非 DMA）的列數；用來分辨「網站異常」與「這張保單沒有類全委」 */
  others?: number;
  /** 整頁讀不到任何標的時的網頁摘要（長度、開頭、文字內容），寫進 log 查官網回了什麼 */
  excerpt?: string;
}

export interface NavPoint {
  /** YYYY/MM/DD */
  date: string;
  nav: string;
}

/** 解析後的標的資訊。 */
export interface FundInfo {
  code: string;
  currency: string;
  rawName: string;
  /** 投信簡稱，例如 中信 */
  manager: string;
  /** 帳戶名稱，例如 豐收富利3AB雙核心動態風控 */
  account: string;
  /** 撥回方式，例如 月撥現、轉投入、雙週撥現、累積、月撥現N */
  variant: string;
  /** 名稱尾碼，例如 PLUS */
  suffix: string;
  /** 2023/7/1 後不提供新契約 */
  closed: boolean;
}

/** 速報上的一行：撥回方式不同但淨值相同的標的合併為一行。 */
export interface ReportLine {
  codes: string[];
  name: string;
  nav: string;
  date: string;
  closed: boolean;
  seriesName: string;
  emoji: string;
  seriesOrder: number;
}
