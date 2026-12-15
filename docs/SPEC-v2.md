# LINE 淨值機器人 v2 開發規格書（超越精財網）

最後更新：2026-12-15（r6，新增類全委標示與月報資料來源）
依據：`docs/ROADMAP.md`（方向評估與路線圖）、`PLAN.md`（v1 規格）、`main` 上的 v1 程式碼（`src/`）
狀態：草案。**v1 法巴機器人做穩之前不開工。** 標示「（推測）」者未實測，開工前要先驗證。

---

## 0. 範圍與原則

| 原則 | 說明 |
|---|---|
| 個人專案 | 不以公司名義經營。主要使用者是業務員，他們把資料轉給客戶看是預期用途。 |
| 好友端不推播 | 免費版只用 reply 與 LIFF，不吃推播額度。主動推播只給比爾，以及日後的付費訂閱者（第 3.7 節）。 |
| 不回補、不自算 | 不回補歷史淨值，也不自行計算報酬率（唯一例外：當次撥回率依比爾指定的「撥回金額 ÷ 基準日淨值」換算）。績效一律照抄官網現成欄位。**不做走勢圖**（沒有歷史資料就做不出來）；每日淨值仍從上線日起全部保留，以表格呈現。 |
| 官網有才放 | 官網沒有的數字一律不提供，也不估算。 |
| 警語先到位 | 警語文字以比爾 Mac 上 `/Users/apple/compliance/outputs` 的檢核表為準，存在 `config/app.disclaimers`，不寫死在程式。**凡是對外呈現績效或撥回率的功能，上線前警語必須到位**（第一階段就要）。 |
| 相容 v1 | 沿用 v1 現有的資料格式與欄位名（`users.codes/series/placement`、`navs/{date}.funds`、`NavPoint`），新增欄位只擴充、不改名。 |

不在 v2 範圍：歷史淨值回補、自算報酬率或年化數字、好友端的免費主動推播、App 版。

---

## 0.1 每檔標的資料清單

LIFF 單檔頁與單檔文字查詢要提供的資料。必備四項由比爾指定（2026-12-15）。

**必備**

1. **帳戶基本資料**：取自**帳戶月報 PDF**（確保正確），每月 15 日以後讀當月月報，月報上的全部欄位都存（§2.7、§3.10、§3.11）。
2. **淨值**：每天的淨值與淨值日期，**從上線日起全部保留、不刪除**，有幾天放幾天，存 `history/{code}`（§2.3），單檔頁以表格由新到舊列出。
3. **績效**：官網全部期間，含撥回、不含撥回兩組（§2.1、§3.1）。
4. **當次撥回率** = 當次每單位撥回金額 ÷ 撥回基準日淨值（比爾指定算法）。基準日淨值優先取 `history/{code}`；上線前的基準日則從官網淨值頁的歷史列取該日一筆（實測）。顯示時標明「依撥回金額 ÷ 基準日淨值換算」。

**補充**

5. 當次每單位撥回金額（來源：官網或撥回公告，實測）。
6. 當次撥回基準日。
7. 下一次撥回基準日：依基本資料中的規則加台灣交易日曆推算（§3.10）。
8. 撥回方式：月撥現、轉投入、累積等（v1 已有）。
9. 所屬系列（保單）（v1 已有）。
10. 停售標記（v1 已有）。
11. 各項資料各自的資料日期：淨值日期、績效日期、撥回基準日分開標示。
12. 官網連結（v1 已有）。
13. 警語：依 `/Users/apple/compliance/outputs` 檢核表（§0）。
14. 類全委標示：特色圖示與「食品成分標籤」式的完整標示，資料取自月報（§3.11）。

累積型標的沒有撥回，第 4 到 7 項不顯示。

---

## 1. 架構延伸

v1 是單一 TypeScript 專案：`src/scraper`（抓取與解析）、`src/job`（Cloud Run Job）、`src/webhook`（LINE webhook，Cloud Run）、`src/core`（命名、速報、行事曆）、`src/line`（LINE client）。v2 依同樣結構新增：

```
src/scraper/perf.ts      績效頁抓取與解析
src/job/                 + 績效步驟、series 追加、提醒評估、付費推播
src/api/                 LIFF 用 REST API（與 webhook 同一個 Cloud Run 服務的 /api/** 路由）
src/insurers/            第三階段：保險公司 adapter
liff/                    LIFF 前端（Vite + React，Firebase Hosting）
src/cardgen/             第二階段後：分享圖卡（satori + @resvg/resvg-js，同一服務）
```

### 1.1 LINE 與 LIFF 前置條件

- **LIFF 建在 LINE Login Channel，且必須與 Bot 的 Messaging API Channel 在同一個 Provider 下。** 不同 Provider 時同一個人的 userId 不同，LIFF 與 Bot 的訂閱會串不起來。比爾已確認會建在同一個 Provider。
- LIFF App 的 scope 要開 `openid`（`liff.getIDToken()` 才有值），另開 `profile` 以取得顯示名稱（付費對帳用，第 3.7 節）。
- 後端以 `POST https://api.line.me/oauth2/v2.1/verify`（`id_token` + `client_id`）驗證，`client_id` 是 **LINE Login Channel ID**，不是 Messaging API 的。驗證結果的 `sub` 即 userId。不接受前端自報的 userId。

### 1.2 網域與效能

- LIFF 放 Firebase Hosting，以 `rewrites` 把 `/api/**` 轉到 Cloud Run 服務，前端同網域呼叫，**不需設定 CORS**。
- ID token 驗證結果在服務記憶體內快取（key = token 雜湊，存到 token 的 `exp` 為止），避免每個請求都多一次對 LINE 的往返。
- `GET /api/funds` 是公開資料，不需 ID token，可設 `Cache-Control: max-age=300`。

---

## 2. 資料模型（Firestore）

### 2.1 `snapshots/latest`（擴充，第一階段）

v1 已有頂層欄位 `funds`、`catalog`、`pendingNotices`、`reportedUnlisted`、`lastScanDate`。新增**頂層** `perf`，與 `funds` 平行，績效失敗時可整欄沿用舊值：

```ts
// snapshots/latest.perf: Record<code, FundPerf>
interface FundPerf {
  asOf: string;                          // 官網績效資料日期，YYYY/MM/DD（與 NavPoint.date 同格式）
  withDist: Record<string, number>;      // 含撥回，key = 官網表頭原文（例如「一個月」「成立以來」）
  withoutDist: Record<string, number>;   // 不含撥回
  dist?: { amount: number; baseDate: string; baseNav: number; rate: number }; // 當次撥回：金額、基準日、基準日淨值、撥回率 = amount ÷ baseNav（§0.1）
  sourceUrl: string;
}
```

- 每個撥回方式（DMA118、DMA119…）各自一筆，不合併（第 3.3 節說明顯示方式）。
- 值為 `--`、空白或解析不出數字時，不寫入該 key。數字去掉 `%` 與千分位後以 `Number()` 轉換，`NaN` 一律丟棄。
- `config/app.perfPeriods` 設定顯示順序與簡稱，官網表頭改名時只改設定。
- 大小估算：法巴約 150 檔 × 2 組 × 約 10 期間，加上現有欄位約 100 到 200KB，低於 1MB 上限。第三階段改為每家一份文件（第 3.9 節）。

### 2.2 `navs/{yyyy-mm-dd}`（v1 已有，不變）

格式維持 v1：`{ funds: { [code]: NavPoint } }`，`NavPoint = { date: 'YYYY/MM/DD', nav: '9.94' }`（字串）。用途為每日備份與稽核。

### 2.3 `history/{code}`（新增，第一階段）

每檔的每日淨值，從上線日起全部保留、永不刪除。Firestore 不支援巢狀陣列，用平行陣列：

```ts
{ dates: string[] /* YYYY/MM/DD，遞增 */, navs: number[] /* 去千分位後轉 number，NaN 不寫 */, updatedAt: Timestamp }
```

- 只在該檔淨值日期推進，或同一日期淨值被更正時追加，12:15 到 13:30 的重試不會重寫。
- 一年約 250 筆、約 6KB。
- 用途：單檔頁淨值表、當次撥回率的基準日淨值。不畫走勢圖。

### 2.4 `users/{lineUserId}`（擴充）

v1 已有欄位保留原名：

```ts
{
  // v1 已有
  codes: string[];                        // 單檔訂閱
  series: string[];                       // 整個系列訂閱（完整列出的保單，如好利成彰）
  placement?: Record<string, string>;     // 多商品標的要列在哪個系列
  // v2 新增
  hasAlerts?: boolean;                    // 有啟用中的提醒（提醒評估只查這些人，第 3.6 節）
  paidUntil?: string;                     // 付費推播到期日 YYYY-MM-DD；沒有 = 免費版
  displayName?: string;                   // 從 LIFF profile 取得，付費對帳用
  adminNote?: string;                     // 比爾手動加的備註
  shortId?: string;                       // 6 碼英數短碼，建立時產生且全站唯一，用於管理指令
  createdAt?: Timestamp;
  lastActiveAt?: Timestamp;
}
```

### 2.5 `alerts/{userId}`（新增，第二階段）

提醒獨立成集合，評估時不需掃 `users/`：

```ts
{ items: Alert[] }   // 每人最多 20 條
interface Alert {
  id: string;
  type: 'navBelow' | 'navAbove' | 'distRateChange' | 'newFund';
  code?: string;                 // navBelow / navAbove / distRateChange 必填
  series?: string;               // newFund：指定系列；不填 = 全站新增標的
  threshold?: number;            // navBelow / navAbove 必填
  armed: boolean;                // true 才會觸發（跨回門檻才重新啟用，見第 3.6 節）
  lastTriggeredDate?: string;    // 觸發時的淨值日期
}
```

### 2.6 其他集合

| 集合 | 用途 |
|---|---|
| `alertHits/{userId}` | 尚未確認看過的提醒觸發紀錄，`{ hits: { alertId, text, navDate }[] }` |
| `pushLog/{yyyy-mm}` | 當月實際送出的推播則數，`count` 以 `FieldValue.increment` 累加（v1 尚未實作，v2 補上） |
| `pushDeliveries/{yyyy-mm-dd}` | 當日已成功推播的 userId 清單（付費推播的冪等紀錄） |
| `payments/{autoId}` | 付費紀錄：userId、金額、方式、延長天數、新到期日、開通時間 |
| `stats/{yyyy-mm-dd}` | 當日查詢次數、LIFF 開啟次數、`activeUsers: string[]`（當日活躍 userId，用於計算每週活躍人數） |
| `labels/{account}`、`labelOverrides/{account}` | 類全委標示與比爾的覆寫（§3.11.4） |
| `config/app`（擴充） | `perfPeriods`、`disclaimers`、`liffId`、`liffUrl`、`priceMonthly`、`priceYearly`、`paidPushEnabled` |

### 2.7 `profiles/{code}`（新增，第一階段後）

每檔標的的基本資料，來自說明 PDF，**每檔只解析一次**：

```ts
{
  distRule?: string;          // 撥回基準日規則原文，例如「每月第一個交易日」
  distRuleKind?: { kind: 'dayOfMonthRollForward'; day: number } | { kind: 'daysOfMonthRollForward'; days: number[] } | { kind: 'firstTradingDayOfMonth' } | { kind: 'unknown' }; // 解析成可計算的規則；無法辨識時為 unknown
  fields: Record<string, string>; // 其他基本資料，key = PDF 上的欄位名原文（例如成立日、計價幣別、代操機構、撥回機制）
  pdfUrl: string;
  pdfHash: string;            // PDF 內容雜湊，用來判斷是否需要重新解析
  parsedAt: Timestamp;
  manual?: boolean;           // 比爾手動補的資料，不會被自動解析覆蓋
}
```

---

## 3. 功能規格

### 3.1 績效抓取（第一階段）

- **來源**：法巴官網單檔的「基金績效」頁（比爾已確認有現成欄位）。抓**全部期間**，**含撥回、不含撥回兩組都抓**。
- **Appleline 已驗證的取法**（`scheduledscraper/src/shared/fund-scraper.ts`，原本用於一般基金如 AB049）：
  1. 開 `https://cardif.moneydj.com/main.asp`，在 `#fundetfSearchCode` 輸入代號並送出。
  2. 讀 `#SysJustIFRAME` 的 `src`，前往該網址（第二層頁面）。
  3. 點「基金績效」連結（`//a[text()="基金績效"]`），等待 `#DataTables_Table_0`。
  4. `#DataTables_Table_0`（單層表頭）：依表頭文字取「自今年以來報酬率(%)」「年化標準差(%)」「Sharpe」「Beta」等。
  5. `#DataTables_Table_1`（雙層表頭，累積報酬率）：期間名稱在 `thead` 第二列；資料列 `td[0]` 是隱藏控制欄、`td[1]` 是名稱、`td[2]` 起依序對應各期間。
- **v2 做法**：沿用「依表頭文字定位」的解析，但用 v1 的 `fetchBig5` 走一般 HTTP：直接請求 iframe 網址，再從「基金績效」連結的 `href` 直接請求，不點擊。HTTP 拿不到表格內容時才考慮 Puppeteer，屆時要另評估 Cloud Run Job 的記憶體與逾時（v1 目前是純 HTTP，沒有 Chromium）。
- **編碼**：v1 實測官網是 Big5。績效頁開工時先確認編碼。
- **開工時實測**：DMA 的績效頁是否同樣是這兩張表，含撥回與不含撥回是兩張表、同表兩組欄位，還是要切換分頁。先把 1 到 2 檔 DMA 的完整 HTML 存成測試 fixture，再定欄位對應。
- **執行時機**：一天只抓一次。在 `runs/{date}` 加 `perfDone` 旗標；**比爾的淨值速報送出之後**才抓，不拖慢速報。之後的重試若 `perfDone` 已為 true 就跳過。
- **失敗處理**：單檔失敗沿用前一次的 `perf[code]`。全部失敗時，在隔天速報最後加一行「⚠️ 昨日績效資料未更新」（當天速報已送出）。
- 官網績效若非每日更新，以 `asOf` 比對，沒變就不寫。

### 3.3 LIFF 頁面（第一階段）

LIFF size：`full`。路由：

| 路徑 | 內容 |
|---|---|
| `/` 我的標的 | 依 `codes`、`series`、`placement` 組出的清單（與「淨值」文字回覆同一套邏輯）：名稱、淨值、淨值日期、一個預設績效數字（含撥回，期間取 `perfPeriods` 第一個）；第二階段起最上方置頂未讀提醒 |
| `/search` 搜尋 | 依系列分組列出全部標的，可用代號、名稱、投信搜尋；勾選即訂閱或取消。合併列示的標的勾一次就是整組（與文字指令「訂閱 DMA118」行為一致）；完整列出的保單可整個系列訂閱 |
| `/fund/:code` 單檔頁 | §0.1 全部資料：基本資料、淨值表（`history`，由新到舊）、績效表、撥回資訊（當次撥回金額、撥回率、基準日、下一次基準日）；官網連結；警語 |
| `/compare` 比較（第二階段） | 第 3.5 節 |
| `/alerts` 提醒設定（第二階段） | 第 3.6 節 |

**單檔頁的績效表**：列 = 期間，欄 = 含撥回、不含撥回。合併列示的標的若各撥回方式的績效數字相同，只顯示一組；不同時，上方加撥回方式切換（月撥現／轉投入／累積…），預設為網址上的代號。

API（`src/api`，`/api/funds*` 公開，其餘需 ID token）：

| Method | Path | 說明 |
|---|---|---|
| GET | `/api/funds` | 全部標的摘要（`catalog` + `funds` + 每檔預設績效） |
| GET | `/api/funds/:code` | 單檔詳情：完整 `perf`、同組代號 |
| GET | `/api/me` | `{ codes, series, placement, paidUntil, hits }` |
| PUT | `/api/me/subs` | body `{ codes, series, placement }`，整批取代；伺服器驗證代號與系列存在、自動補齊合併列示的同組代號，與文字指令共用同一個寫入函式 |
| DELETE | `/api/me/alert-hits` | 前端顯示完提醒後呼叫，清除 `alertHits`（第二階段） |
| GET/PUT | `/api/me/alerts` | 第二階段 |

- 第一次呼叫 `/api/me` 時，若 `users/{id}` 不存在就建立，並寫入 `displayName`、`shortId`。
- Rich Menu 改為：「查詢淨值」（文字）、「我的標的」（開 LIFF `/`）、「搜尋訂閱」（開 LIFF `/search`）。
- 文字指令全部保留，作為 LIFF 打不開時的備案。

### 3.4 文字回覆調整（第一階段）

- **「淨值」回覆拆成兩則訊息**（同一次 reply，最多 5 則，都免費）：
  1. 第一則：v1 速報原樣，純文字，業務員長按整則轉貼給客戶時不會帶到 LIFF 連結。
  2. 第二則：「📊 績效與訂閱：<LIFF 連結>」，第二階段起前面再加置頂提醒。
- 績效**不放進第一則速報**，維持好轉貼的長度。
- 單檔查詢「DMA012」：增加含撥回的 3 個期間（預設一個月、一年、成立以來，可設定），並附撥回相關警語一行。
- 所有警語改讀 `config/app.disclaimers`（第一階段就做）。

### 3.5 比較排行（第二階段）

- 範圍：同一系列，或使用者勾選的 2 到 5 檔。
- 指標：使用者選期間，以及含撥回或不含撥回；另可依撥回率排序（官網有才列）。
- 只呈現官方數字，不加「推薦」「最佳」等字眼；表頭註明資料日期。
- 底部固定警語（`config/app.disclaimers.compare`）。

### 3.6 查詢時提醒（第二階段）

- 類型：淨值低於、淨值高於、撥回率變動（官網有才開放）、新增標的（可指定系列，不指定 = 全站；沿用 v1 的新增偵測）。
- 每人上限 20 條，存在 `alerts/{userId}`；`users.hasAlerts` 同步更新。
- **評估**：每天淨值更新完成後，讀 `alerts` 集合（不掃 `users/`），逐條比對，命中就寫入 `alertHits/{userId}`。
- **重複觸發規則**：觸發後 `armed = false`；淨值回到門檻另一側時才重新 `armed = true`。所以連跌 5 天只提醒一次，反彈過門檻後再跌破才會再提醒。
- **不推播**。顯示時機：
  - 打「淨值」時，放在第二則訊息最上方，例如「🔔 DMA115 淨值 9.48，低於你設的 9.50」。reply 呼叫成功後才清除對應的 hits。
  - 開 LIFF 時置頂顯示，前端顯示後呼叫 `DELETE /api/me/alert-hits` 才清除。讀取本身不清除，避免網路重試時漏看。
- 付費訂閱者：提醒併入其每日推播（第 3.7 節），推播成功後清除。

### 3.7 付費推播（第二階段後，視需求）

- 開關：`config/app.paidPushEnabled`，預設關閉。
- 內容：每個交易日 1 則合併速報（訂閱標的 + 當日提醒）。**到期前 3 天起，在這則推播最後一行提醒續費**（付費者通常不會手動查詢，放在查詢回覆會漏看）。
- 資格：`users.paidUntil >= 今天`。
- 時機：比爾的速報送出之後，依序推送。
- **額度保護**：
  - 每送出一則就 `pushLog/{yyyy-mm}.count` 加 1。
  - 已用量取 `max(pushLog.count, LINE quota/consumption)`（LINE 的統計有延遲）。
  - 送出前預估本月剩餘額度，不足以推完全部付費者時，當天全部不推，並在隔天比爾的速報中告知，避免部分人收到、部分人沒有。
- **冪等與錯誤隔離**：
  - 每成功送給一人，就把 userId 加進 `pushDeliveries/{date}`；重跑時跳過已送達者。
  - 單一使用者失敗（例如已封鎖官方帳號）只記錄，不中斷後面的人；連續 3 天失敗的使用者自動暫停推播，並列入比爾的速報。
- **方案容量**：輕用量最多約 7 位付費者；超過就升中用量（NT$1,000／月，約 135 人）。
- **定價建議**：NT$99／月或 NT$990／年（打平需 11 位付費者，詳見 ROADMAP）。
- **收款與開通**：
  - 初期以轉帳或 LINE Pay 轉帳；付費者在 LIFF「我的帳號」頁看到自己的 `shortId`，轉帳時附上。
  - 比爾用管理指令開通：「開通 <shortId> 30」，新到期日 = `max(今天, paidUntil) + 30 天`，提早續費不吃掉剩餘天數。同時寫一筆 `payments`。
  - 付費者超過 30 人時，再接金流定期定額（綠界或藍新，推測），以 webhook 自動延長。
- **管理指令**（只接受比爾的 userId）：
  - `開通 <shortId> <天數>`、`停用 <shortId>`
  - `備註 <shortId> <文字>`：寫入 `adminNote`
  - `付費名單`：列出 shortId、`displayName`、`adminNote`、到期日
  - `本月推播用量`
- 到期後自動停推，恢復免費版。
- 稅務：個人持續收費可能要辦營業登記或報稅，開放收費前先問會計師（推測）。

### 3.8 分享圖卡（第二階段後）

- 從 LIFF 單檔頁或比較頁按「產生圖卡」，產生 1080×1350 PNG，用 `liff.shareTargetPicker` 或下載後轉傳。
- 產圖用 `satori`（版面轉 SVG）+ `@resvg/resvg-js`（轉 PNG），在現有 Cloud Run 服務內完成，不需 Chromium。中文字型選子集化的 Noto Sans TC，控制映像檔大小。
- 內容：標題、資料日期、淨值、選定的績效數字（註明含撥回或不含撥回）。
- 底部固定：資料來源、「個人整理，非保險公司官方資訊」、「過去績效不代表未來」，以及撥回相關警語，逐條對照 `/Users/apple/compliance/outputs` 的檢核表。
- 不放個人聯絡方式（業務員要加自己的資訊時另議）。
- **快取鍵**：卡片類型 + 代號組合（比較頁要排序後串接）+ 期間 + 含／不含撥回 + 資料日期。存 Cloud Storage，30 天自動刪除。

### 3.9 多保險公司（第三階段）

Adapter 介面：

```ts
interface InsurerAdapter {
  id: string;                                            // 'cardif', ...
  listFunds(): Promise<FundInfoLike[]>;                  // 代號、名稱、系列（保單）、停售
  fetchNavs(codes: string[]): Promise<Record<string, NavPoint>>;   // 逐檔或整頁一次抓都適用；沿用 v1 NavPoint
  fetchPerf?(codes: string[]): Promise<Record<string, FundPerf>>;  // 官網沒有就不實作
}
```

- **代號規則**：內部一律帶前綴（`cardif:DMA115`、`<insurer>:<code>`）。**沒有前綴的代號一律視為 `cardif:`**，所以 v1 既有的 `users.codes`、文字指令都不用遷移。
- **Snapshot 拆分**：改為每家一份 `snapshots/{insurerId}`（法巴沿用 `snapshots/latest` 直到重構完成），避免單一文件超過 1MB。
- 先盤點各家網站平台，同為 MoneyDJ 白牌平台者優先（推測可共用大部分解析程式）。
- 試行 2 到 3 家，每家須連續 2 週抓取成功率 ≥ 95% 才開放給好友。
- 每家獨立失敗，不影響其他家。

### 3.10 配息基準日與基本資料（第一階段後，約 1 到 2 天）

- **背景**：撥回基準日的規則通常是一行字，例如「每月第一個交易日」，**規則不會變**。
- **資料來源（2026-12-15 比爾指定）**：基本資料一律取自**帳戶月報 PDF**，以確保正確。
- **撥回基準日規則取自「投資帳戶介紹 PDF」**（2026-12-15 實際看過一份）：
  - 範例：`https://life.cardif.com.tw/documents/418719/1546575/120-121.pdf` 是「科技智選投資帳戶（台新投信）」的投資帳戶介紹，檔名就是同帳戶的代號組（DMA120 月撥現、DMA121 轉投入）。**每個帳戶頁面都有這份 PDF 的連結**（比爾確認），程式從帳戶頁面讀連結取得網址，不靠猜檔名；檔名與代號組一致只作為交叉檢查。
  - 表格欄位「基準日」：「每月第16日，如遇假日遞延」；註 1：「如遇非資產評價日時則順延至次一資產評價日」。
  - 同一份還有：撥回年率規則（依 NAV 區間，例如「NAV＜8：不撥回」）、加碼機制、投資類型、投資區域、計價幣別、風險等級、投資範圍、投資策略、保管銀行、保管費、管理費。這些也一併存進 `profiles/{code}.fields`。
  - 「投信得於每年 10 月提供次一年度之撥回年率」：撥回年率規則每年可能變一次，所以投資帳戶介紹 PDF 每月比對一次雜湊，有變才重新解析並通知比爾。
  - 月報有撥回說明時，與投資帳戶介紹交叉比對，不一致就通知比爾。
- **何時解析**：
  - 每月 15 日以後（月報通常此時已上架），每個交易日檢查一次是否有新月份的月報，抓到就解析，該月不再重抓。
  - 上線時對全部標的抓最近一期月報。
  - 新增標的出現時立即抓最近一期月報。
  - 撥回規則與上月不同時通知比爾（規則照理不會變，變了代表解析或資料有問題）。
- **解析**：Node.js 用 `pdfjs-dist` 或 `pdf-parse` 取文字，以關鍵字找到「基準日」所在的那一行存成 `distRule`，再以規則表轉成 `distRuleKind`。其他欄位依 PDF 上的欄位名存入 `fields`。解析不到的欄位不寫，也不猜。
- **下一個基準日**：不從 PDF 讀日期，由程式依規則推算，使用 v1 `src/core/calendar.ts` 的台灣假日表（非資產評價日 = 週末與台灣假日）。`distRuleKind` 至少支援：
  - `dayOfMonthRollForward(N)`：每月第 N 日，遇非評價日順延（例如科技智選：每月 16 日）。
  - `daysOfMonthRollForward([N1, N2])`：每月多個日期（示意頁的趨勢創新：每月 1 日、16 日）。
  - `firstTradingDayOfMonth`：每月第一個交易日。
  - 其他寫法先歸為 `unknown`，只顯示原文。
- **顯示**：
  - LIFF 單檔頁：「撥回基準日：每月第一個交易日（下一次：2027/01/04）」，下方列出基本資料。
  - 單檔文字查詢「DMA118」：加一行「下一次撥回基準日：2027/01/04」。
  - 累積型標的沒有撥回，不顯示。
- **失敗與備案**：
  - 規則無法辨識（`unknown`）時，只顯示規則原文，不推算日期，並列入比爾的速報。
  - 管理指令「基準日 DMA118 每月第一個交易日」可手動補規則，標記 `manual: true`。
- **開工時實測**：月報 PDF 的網址規則（是否可由代號與年月組出）、上架日期、是否每個帳戶一份（同一帳戶的各撥回方式共用）、文字可否直接取出（若是掃描圖片就要改走人工補）。

### 3.11 類全委標示（產品特色展示）

參考比爾提供的示意頁 `docs/mockups/聚焦類全委_網頁示意.html`：用「像看食品標示一樣挑類全委」的方式呈現每個帳戶的特色。**資料取自帳戶月報 PDF，每月 15 日以後讀**（與 §3.10 同一份月報、同一次解析）。

#### 3.11.1 列表卡片（LIFF 新頁 `/labels`，也可作為 `/search` 的卡片樣式）

每個帳戶（同一帳戶的各撥回方式合為一張）一張卡片：

- 帳戶名稱、幣別、風險等級（RR）、代號組（例如 DMA083／084／127(N)）
- 波動度（一年）
- 特色圖示列：有的亮起、沒有的變灰。示意頁的圖示為：台股、全球股票、股債平衡、ETF 組合、基金組合、風控機制、加碼撥回、美元計價（圖示清單存在設定，可增減）
- 主要風險：一行摘要（即完整標示的「過敏原」）
- 「查看完整標示 ▸」
- 頁首標示「資料截至 yyyy/mm/dd 月報」
- 篩選：依標示（可複選，需全部符合）、依辣度；無結果時提示少選一個或清除篩選
- 頁尾固定警語：撥回來源可能為本金、撥回率與金額非固定、加碼依淨值條件觸發不保證、過去績效不代表未來（依檢核表）

#### 3.11.2 完整標示（食品成分標籤）

| 標籤欄位 | 投資商品用語 | 月報來源與規則 |
|---|---|---|
| 品名 | 帳戶名稱 | v1 簡稱（去掉投資帳戶、撥回方式） |
| 代號 | 投資標的代碼 | 同帳戶所有撥回方式的代號 |
| 製造商 | 代操投信 | 月報 |
| 產地 | 幣別／風險等級 | 月報 |
| 淨重 | 帳戶規模 | 月報（保留原幣別單位，例如 6.3 億台幣、9,836 萬美元） |
| 成份表 | 資產配置 | 月報資產配置；示意頁有「（推估）」標記的，表示月報沒有直接給、由持股推得 |
| 辣度 | 年化波動度 | 月報一年波動度；分級：7% 以下不辣、7–10% 小辣、10–18% 中辣、18% 以上大辣（門檻存設定） |
| 料理方式 | 投資方式 | 月報投資策略，摘成一句（例如「ETF 組合：主動式 ETF 約 5 成」） |
| 保存方式 | 風險控管機制 | 恆溫＝有明確波動目標；溫控＝依市場指標調整；常溫＝由經理人判斷；附一句說明 |
| 撥回方式 | 資產撥回機制 | 月報撥回說明，依撥回方式分行（例如淨值區間對應年率、加碼條件、累積型／轉投入型註明） |
| 過敏原 | 主要風險 | 由規則產生，例如：台股集中與波動倍數、非投等債與新興市場債比例、可用槓桿／反向 ETF、近 12 個月有幾個月撥回含本金、撥回高於報酬 |
| 標示日期 | 月報日期 | 月報資料日期 |

- 標籤下方附「標示怎麼看？」對照表（食品標示 → 投資商品用語）與「只描述帳戶裡有什麼，不代表績效好壞」說明。
- LIFF 單檔頁在 §0.1 的資料之上加一個「類全委標示」區塊；單檔文字查詢不放完整標示（太長），只加一行「辣度：中辣（一年波動 11.5%）」與 LIFF 連結。

#### 3.11.3 資料產生方式

- 能直接從月報取的數字（規模、波動度、資產配置比例、撥回規則、撥回含本金月數）一律照抄，不估算。
- 需要判斷的欄位（特色圖示、料理方式、保存方式、過敏原）先用**規則表**由月報數字產生，例如：台股比重 ≥ 50% → 亮「台股」；有加碼撥回條件 → 亮「加碼撥回」；幣別為美元 → 亮「美元計價」。
- 規則產生不了或不夠精準的，存在 Firestore `labelOverrides/{account}`，由比爾覆寫，月報更新時不會被蓋掉；覆寫值與月報數字差太多時提醒比爾。
- 每月新月報解析後，產生新標示前先列出與上月差異，附在比爾的速報中（例如「趨勢得利：辣度 小辣 → 中辣」）。

#### 3.11.4 資料模型

```ts
// labels/{account}：account = 同帳戶代號組的代表代號
{
  reportDate: string;               // 月報日期
  name: string; codes: string[];
  manager: string; currency: string; rr: string;
  aum: string;                      // 原文，含單位
  allocation: string;               // 成份表一行
  allocationEstimated?: boolean;
  vol1y: number; spice: '不辣' | '小辣' | '中辣' | '大辣';
  method: string; control: { kind: '恆溫' | '溫控' | '常溫'; note: string };
  distribution: string[];           // 撥回方式，每行一條
  risks: string;                    // 過敏原
  badges: string[];                 // 亮起的特色圖示
  capitalDistMonths?: number;       // 近 12 個月撥回含本金月數
  pdfUrl: string; parsedAt: Timestamp;
}
```

- 月報原始全文另存 Cloud Storage（`reports/{account}/{yyyy-mm}.pdf`），供日後核對。

---

## 4. 非功能需求

| 項目 | 要求 |
|---|---|
| 回覆速度 | webhook 回覆 < 1 秒（只讀 `snapshots/latest` 與 `users/{id}`）；LIFF 首頁 < 2 秒 |
| 寫入時機 | `stats`、`lastActiveAt` 與 LINE reply 並行送出，並在回應 HTTP 200 之前 `await` 完成（Cloud Run 回應後會降 CPU，不能留背景寫入） |
| 成本 | Google Cloud 每月預算告警 NT$100（不含 LINE 方案費） |
| 推播額度 | 所有推播都經過同一個額度檢查函式（`pushLog` + quota API），沒有其他推播路徑 |
| 個資 | 只存 LINE userId、LIFF 取得的顯示名稱、訂閱、提醒、付費紀錄與比爾的備註；付費紀錄不存卡號 |
| 監控 | 績效全數失敗、額度達 80%：有速報時附在當日速報最後；當日未達更新門檻時，附在 13:30 的失敗通知中。都不另外推播 |
| 測試 | 解析器以存檔的官網 HTML（Big5）做單元測試；每個 adapter 都要有 fixture；提醒的重新啟用、付費推播的冪等都要有單元測試 |

---

## 5. 分階段工作項目與驗收

### 第零階段：v1 做穩（進行中）

- [ ] 連續 4 週，每個交易日 13:30 前更新成功、無漏推
- [ ] `navs/{date}` 每日歸檔正常
- [ ] 建立 LINE Login Channel（與 Messaging API Channel 同一個 Provider）與 LIFF App

### 第一階段：查詢體驗（約 2 週）

- [ ] 實測 DMA 績效頁，存 fixture，定欄位對應
- [ ] `history/{code}` 每日淨值保留（淨值日期推進時追加）
- [ ] 當次撥回金額來源實測；撥回率 = 撥回金額 ÷ 基準日淨值
- [ ] 績效抓取寫入 `snapshots/latest.perf`（`perfDone` 一天一次，速報後執行）
- [ ] **警語設定化：`config/app.disclaimers` 依 `/Users/apple/compliance/outputs` 檢核表填好**
- [ ] `src/api`：ID token 驗證與快取、`/api/funds`、`/api/funds/:code`、`/api/me`、`PUT /api/me/subs`（與文字指令共用寫入函式）
- [ ] LIFF `/`、`/search`、`/fund/:code`；Firebase Hosting rewrites
- [ ] 「淨值」回覆拆兩則、單檔查詢加績效
- [ ] Rich Menu 更新
- [ ] `stats` 每日統計（含 `activeUsers`）
- 驗收：比爾在 LIFF 完成搜尋、訂閱（含整組與整個系列），文字指令「我的標的」看得到同樣結果；單檔頁績效與官網逐欄比對 5 檔，數字一致；警語逐條對照檢核表

### 第二階段：比較與提醒（約 1 到 2 週）

- [ ] `/compare` 比較排行
- [ ] `alerts/{userId}`、`/alerts` 設定頁、每日評估、`armed` 重新啟用
- [ ] 置頂顯示與 `DELETE /api/me/alert-hits`
- 進入條件：第一階段指標達標（好友數與每週活躍人數，門檻待比爾定，例如 30 位好友、每週 100 次查詢）
- 驗收：設一條必然觸發的提醒，隔天打「淨值」會在第二則看到且只出現一次；淨值持續低於門檻時不再重複提醒

### 第一階段後：月報解析、配息基準日、類全委標示（約 1 到 1.5 週，推測）

- [ ] 實測月報 PDF 的網址規則、上架日期與格式，存 2 到 3 份 fixture（不同投信各一）
- [ ] 每月 15 日以後的月報檢查與解析；`profiles/{code}`、`labels/{account}`
- [ ] 特色圖示、保存方式、過敏原的規則表；`labelOverrides` 覆寫
- [ ] LIFF `/labels` 卡片列表與篩選、單檔頁完整標示
- [ ] 月報差異附在比爾速報
- [ ] 下一個基準日推算（含跨年、假日）
- [ ] 單檔頁與單檔文字查詢顯示
- 驗收：抽 5 檔與月報原文比對規則、基本資料與標示每一欄；推算 2027 年 1 月到 3 月的下一個基準日與人工計算一致；示意頁上的 8 個帳戶，自動產生的標示與示意頁內容一致（或已用覆寫修正）

### 第二階段後（視需求）

- [ ] 付費推播（第 3.7 節）：`pushLog`、`pushDeliveries`、管理指令、`shortId`；先讓 4 到 5 位業務員免費試用 1 個月
- [ ] 分享圖卡（第 3.8 節）：先給 2 到 3 位業務員看草稿

### 第三階段：其他保險公司（每家 1 到 3 天）

- [ ] 盤點各家網站平台
- [ ] 以 adapter 介面重構法巴爬蟲，snapshot 拆分
- [ ] 2 到 3 家試行

---

## 6. 待確認

需要比爾決定：

- [ ] 從 `/Users/apple/compliance/outputs` 的檢核表挑出要用的警語條文（第一階段開工時一起整理）
- [ ] 第二階段的啟動門檻（好友數、每週活躍人數）
- [ ] 第三階段優先哪 2 到 3 家保險公司
- [ ] 付費推播的收款方式

開工時實測：

- [ ] 月報 PDF 的位置、上架時間、格式（第 3.10、3.11 節）
- [ ] 帳戶頁面上「投資帳戶介紹」連結的位置與擷取方式
- [ ] DMA「基金績效」頁的網址、編碼、表格結構，以及含撥回與不含撥回的呈現方式（流程見第 3.1 節）
- [ ] 說明 PDF 的位置、格式，文字能否直接取出（第 3.10 節）

已確認：

- [x] LINE Login Channel 與 Messaging API Channel 建在同一個 Provider（2026-12-14 比爾同意，下同）
- [x] 「淨值」回覆拆兩則：第一則純文字速報，第二則 LIFF 連結
- [x] 提醒觸發後，淨值跨回門檻另一側才重新啟用
- [x] 付費名單存 `adminNote` 與 LIFF 顯示名稱
- [x] 警語檢核表位置：比爾 Mac 上 `/Users/apple/compliance/outputs`
- [x] 官網有現成績效欄位；全部期間都抓，含撥回與不含撥回兩組都要
- [x] 不回補歷史淨值、不自算報酬率
- [x] 好友端不推播；主動推播保留作為付費項目
- [x] 個人專案，主要使用者是業務員
- [x] 配息基準日是 PDF 上的一行規則（例如每月第一個交易日），規則不變；要顯示下一個基準日；PDF 每檔掃一次，基本資料一起取（2026-12-15）
- [x] 不做走勢圖（不回補就沒有歷史資料，2026-12-15）
- [x] 每日淨值從上線日起全部保留；當次撥回率 = 撥回金額 ÷ 基準日淨值（2026-12-15）
- [x] 產品特色以示意頁的卡片＋食品成分標籤方式呈現；基本資料取自帳戶月報 PDF，每月 15 日以後讀（2026-12-15）
- [x] 交易日一律用台灣交易日曆（外幣帳戶也是）；基本資料列出 PDF 上全部欄位（2026-12-15）

---

## 附錄：r2 修訂紀錄（依 2026-12-14 審查意見）

| 審查項目 | 處理 |
|---|---|
| `series` 巢狀陣列 | 改為平行陣列 `dates` / `navs`（§2.3） |
| `users` 欄位與 v1 不符 | 沿用 `codes` / `series` / `placement`，API 對齊（§2.4、§3.3） |
| `navs` 與 `series` 用途矛盾、格式不符 | `navs` 僅作備份且維持 v1 格式；走勢只讀 `series`（§2.2、§2.3） |
| 警語排在第二階段 | 提前到第一階段（§0、§5） |
| LIFF Provider、openid、Login Channel ID、CORS、驗證延遲 | 新增 §1.1、§1.2 |
| 績效抓取重跑、編碼、合併標的、series 白寫 | `perfDone` 速報後一天一次；Big5；單檔頁撥回方式切換；只在日期推進時寫（§3.1 到 §3.3） |
| 提醒結構與邊界 | `alerts` 獨立集合、`series` 欄位、`armed` 重新啟用、明確清除（§2.5、§3.6） |
| 付費推播 | `pushLog`、`pushDeliveries`、錯誤隔離、續費提醒放推播內、`shortId`、`max(today, paidUntil)`、`adminNote`（§2.6、§3.7） |
| snapshot 1MB 風險 | 頂層 `perf`；第三階段每家一份（§2.1、§3.9） |
| adapter 介面 | `fetchNavs(codes)`、沿用 `NavPoint`、無前綴視為 `cardif:`（§3.9） |
| 回覆複製體驗、圖卡、統計、監控措辭 | 兩則 reply、satori 產圖與完整快取鍵、`activeUsers`、寫入時機、監控分情況（§3.4、§3.8、§4） |

## 附錄：r3 修訂紀錄（2026-12-15）

- 新增 §2.7 `profiles/{code}` 與 §3.10 配息基準日與基本資料：說明 PDF 每檔只解析一次，下一個基準日由規則與交易日曆推算。

## 附錄：r4 修訂紀錄（2026-12-15）

- 比爾決定不做走勢圖：刪除 §2.3 `series/{code}`、§3.2 淨值走勢，以及 LIFF 單檔頁、API、圖卡中的走勢內容。`navs/{date}` 照舊每日備份。章節編號保留不重排，舊紀錄中的 §2.3、§3.2 指已刪除的章節。

## 附錄：r5 修訂紀錄（2026-12-15）

- 新增 §0.1 每檔標的資料清單（必備 4 項 + 補充 9 項）。
- 加回每日淨值保存，改名 `history/{code}`（§2.3），只做表格不畫圖。
- 當次撥回率改為「撥回金額 ÷ 基準日淨值」換算。

## 附錄：r6 修訂紀錄（2026-12-15）

- 新增 §3.11 類全委標示（卡片列表與食品成分標籤），參考 `docs/mockups/聚焦類全委_網頁示意.html`。
- 基本資料來源改為帳戶月報 PDF，每月 15 日以後讀（§0.1、§3.10）。

## 附錄：r7 修訂紀錄（2026-12-15）

- 依比爾提供的投資帳戶介紹 PDF（DMA120／121）：撥回基準日規則改取自投資帳戶介紹 PDF（例：每月第 16 日，遇非評價日順延），並支援多種規則寫法；撥回年率、管理費等也從這份取。
