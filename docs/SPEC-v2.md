# LINE 淨值機器人 v2 開發規格書（超越精財網）

最後更新：2026-12-14（r3，LIFF 改由 Rich Menu 開啟、「淨值」回覆維持一則；使用統計對齊 v1 實作）
依據：`docs/ROADMAP.md`（方向評估與路線圖）、`PLAN.md`（v1 規格）、`main` 上的 v1 程式碼（`src/`）
狀態：草案。**v1 法巴機器人做穩之前不開工。** 標示「（推測）」者未實測，開工前要先驗證。

---

## 0. 範圍與原則

| 原則 | 說明 |
|---|---|
| 個人專案 | 不以公司名義經營。主要使用者是業務員，他們把資料轉給客戶看是預期用途。 |
| 好友端不推播 | 免費版只用 reply 與 LIFF，不吃推播額度。主動推播只給比爾，以及日後的付費訂閱者（第 3.7 節）。 |
| 不回補、不自算 | 不回補歷史淨值，也不自行計算報酬率。績效一律照抄官網現成欄位。走勢圖從上線日起每天累積。 |
| 官網有才放 | 官網沒有的數字一律不提供，也不估算。 |
| 警語先到位 | 警語文字以比爾 Mac 上 `/Users/apple/compliance/outputs` 的檢核表為準，存在 `config/app.disclaimers`，不寫死在程式。**凡是對外呈現績效或撥回率的功能，上線前警語必須到位**（第一階段就要）。 |
| 相容 v1 | 沿用 v1 現有的資料格式與欄位名（`users.codes/series/placement`、`navs/{date}.funds`、`NavPoint`），新增欄位只擴充、不改名。 |

不在 v2 範圍：歷史淨值回補、自算報酬率或年化數字、好友端的免費主動推播、App 版。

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
  distRate?: number;                     // 官網有撥回率／配息率欄位才填
  sourceUrl: string;
}
```

- 每個撥回方式（DMA118、DMA119…）各自一筆，不合併（第 3.3 節說明顯示方式）。
- 值為 `--`、空白或解析不出數字時，不寫入該 key。數字去掉 `%` 與千分位後以 `Number()` 轉換，`NaN` 一律丟棄。
- `config/app.perfPeriods` 設定顯示順序與簡稱，官網表頭改名時只改設定。
- 大小估算：法巴約 150 檔 × 2 組 × 約 10 期間，加上現有欄位約 100 到 200KB，低於 1MB 上限。第三階段改為每家一份文件（第 3.9 節）。

### 2.2 `navs/{yyyy-mm-dd}`（v1 已有，不變）

格式維持 v1：`{ funds: { [code]: NavPoint } }`，`NavPoint = { date: 'YYYY/MM/DD', nav: '9.94' }`（字串）。**用途改為每日備份與稽核，走勢圖不讀這個集合。**

### 2.3 `series/{code}`（新增，走勢圖專用，第一階段）

Firestore 不支援陣列裡放陣列，所以用兩個平行陣列：

```ts
{
  dates: string[];   // YYYY/MM/DD，遞增
  navs: number[];    // 與 dates 一一對應；由 NavPoint.nav 去千分位後轉 number，NaN 不寫
  updatedAt: Timestamp;
}
```

- **只在該檔本次抓到新的淨值日期，或同一日期的淨值被更正時才寫入**，12:15 到 13:30 的重試不會重寫沒變的標的。
- 一年約 250 筆，一份文件約 6KB。
- 每個代號各存一份（含合併列示的各撥回方式），走勢圖讀取規則見第 3.2 節。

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
| `stats/{yyyy-mm-dd}` | 台北日期的使用統計，v1 已實作（§3.11）：`counts.{指令}` 各指令次數、`users.{userId}.{指令}` 每人各指令次數、`follows`／`unfollows`。當日活躍好友就是 `users` 的鍵，不另存 `activeUsers`。第一階段再加 `liffOpens`（次數）與 `users.{userId}.liff` |
| `config/app`（擴充） | `perfPeriods`、`disclaimers`、`liffId`、`liffUrl`、`priceMonthly`、`priceYearly`、`paidPushEnabled` |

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

### 3.2 淨值走勢（第一階段）

- 每次抓取後，對「淨值日期有推進或淨值被更正」的代號追加 `series/{code}`。
- LIFF 單檔頁顯示折線圖，區間：1 個月、3 個月、6 個月、1 年、全部。資料不足的區間按鈕停用，並註明「自 yyyy/mm/dd 起累積」。
- **合併列示的標的**（例如 DMA118/119，淨值相同）：走勢圖只畫一條，讀同組第一個代號（與 v1 速報合併規則相同的代表代號）。使用者開 `/fund/DMA119` 時也顯示這條線。

### 3.3 LIFF 頁面（第一階段）

LIFF size：`full`。路由：

| 路徑 | 內容 |
|---|---|
| `/` 我的標的 | 依 `codes`、`series`、`placement` 組出的清單（與「淨值」文字回覆同一套邏輯）：名稱、淨值、淨值日期、一個預設績效數字（含撥回，期間取 `perfPeriods` 第一個）；第二階段起最上方置頂未讀提醒 |
| `/search` 搜尋 | 依系列分組列出全部標的，可用代號、名稱、投信搜尋；勾選即訂閱或取消。合併列示的標的勾一次就是整組（與文字指令「訂閱 DMA118」行為一致）；完整列出的保單可整個系列訂閱 |
| `/fund/:code` 單檔頁 | 名稱、系列、停售標記、淨值；走勢圖；績效表；撥回率（官網有才顯示）；官網連結；警語 |
| `/compare` 比較（第二階段） | 第 3.5 節 |
| `/alerts` 提醒設定（第二階段） | 第 3.6 節 |

**單檔頁的績效表**：列 = 期間，欄 = 含撥回、不含撥回。合併列示的標的若各撥回方式的績效數字相同，只顯示一組；不同時，上方加撥回方式切換（月撥現／轉投入／累積…），預設為網址上的代號。

API（`src/api`，`/api/funds*` 公開，其餘需 ID token）：

| Method | Path | 說明 |
|---|---|---|
| GET | `/api/funds` | 全部標的摘要（`catalog` + `funds` + 每檔預設績效） |
| GET | `/api/funds/:code` | 單檔詳情：完整 `perf`、同組代號、`series` 走勢 |
| GET | `/api/me` | `{ codes, series, placement, paidUntil, hits }` |
| PUT | `/api/me/subs` | body `{ codes, series, placement }`，整批取代；伺服器驗證代號與系列存在、自動補齊合併列示的同組代號，與文字指令共用同一個寫入函式 |
| DELETE | `/api/me/alert-hits` | 前端顯示完提醒後呼叫，清除 `alertHits`（第二階段） |
| GET/PUT | `/api/me/alerts` | 第二階段 |

- 第一次呼叫 `/api/me` 時，若 `users/{id}` 不存在就建立，並寫入 `displayName`、`shortId`。
- **LIFF 只從 Rich Menu 開啟**（第 3.10 節），聊天室的回覆一律不放 LIFF 連結。
- 文字指令全部保留，作為 LIFF 打不開時的備案。

### 3.4 文字回覆調整（第一階段）

- **「淨值」回覆維持一則乾淨的速報**：v1 速報原樣，純文字，不附 LIFF 連結，業務員長按整則就能轉貼給客戶。要看走勢、績效或管理訂閱，從 Rich Menu 開 LIFF（第 3.10 節）。
- 速報超過 5,000 字時沿用 v1 的分段規則；分段只依長度，不另外加連結訊息。
- 績效**不放進速報**，維持好轉貼的長度。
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
  - 打「淨值」時，**只有在有命中提醒時**，於速報之前多送一則提醒訊息（同一次 reply，不含連結），例如「🔔 DMA115 淨值 9.48，低於你設的 9.50」。速報本身維持原樣，轉貼不會帶到提醒。reply 呼叫成功後才清除對應的 hits。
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
- 內容：標題、資料日期、淨值、選定的績效數字（註明含撥回或不含撥回）、迷你走勢圖。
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

- **代號規則**：內部一律帶前綴（`cardif:DMA115`、`<insurer>:<code>`）。**沒有前綴的代號一律視為 `cardif:`**，所以 v1 既有的 `users.codes`、`series/{code}`、文字指令都不用遷移。
- **Snapshot 拆分**：改為每家一份 `snapshots/{insurerId}`（法巴沿用 `snapshots/latest` 直到重構完成），避免單一文件超過 1MB。
- 先盤點各家網站平台，同為 MoneyDJ 白牌平台者優先（推測可共用大部分解析程式）。
- 試行 2 到 3 家，每家須連續 2 週抓取成功率 ≥ 95% 才開放給好友。
- 每家獨立失敗，不影響其他家。

---

### 3.10 Rich Menu（第一階段）

**目的**：LIFF 的入口固定在聊天室下方選單，聊天室回覆不再出現任何連結；新朋友不用記指令也能操作。

**版面**：小尺寸一列三格，圖片 **2500 × 843 px**（JPEG 或 PNG，1 MB 以內），每格約 833 × 843 px。選單列文字（`chatBarText`）：「選單」。預設展開（`selected: true`），讓新朋友一加入就看到。

| 位置 | 按鈕 | 動作 | 內容 |
|---|---|---|---|
| 左 | 查詢淨值 | `message` | 送出文字「淨值」，回覆一則速報（與手動輸入相同） |
| 中 | 管理訂閱 | `uri` | 開 LIFF `https://liff.line.me/{liffId}/`（我的標的：清單、走勢、績效、取消訂閱） |
| 右 | 搜尋標的 | `uri` | 開 LIFF `https://liff.line.me/{liffId}/search`（依商品分組、代號／名稱／投信搜尋、勾選訂閱） |

- 第二階段的「比較」與「提醒設定」放在 LIFF 內的分頁，不增加選單格數，避免選單變擠。
- 「說明」不佔格：選單圖片下緣印一行小字「輸入『說明』看全部指令」。
- 不使用 `postback`：訂閱、商品分組（`placement`）等操作都在 LIFF 內完成，選單只負責入口。

**圖片**：
- 原始檔放在 repo `assets/rich-menu/`（設計稿與輸出的 PNG），文字用圖片內嵌，不靠 LINE 疊字。
- 三格之間留分隔線，按鈕文字至少 80 px 高，手機上一眼可讀；配色沿用速報的 💎 主色。

**建立方式**：
- 以 Messaging API 建立並設為**預設選單**，由部署腳本 `deploy/rich-menu.sh` 執行：建立選單 → 上傳圖片 → 設為預設 → 刪除舊的 API 選單。`liffId` 從環境變數帶入，不寫死。
- 選單定義（版面座標、動作）存在 repo `assets/rich-menu/rich-menu.json`，改按鈕時改這份檔案再重跑腳本。

**和 v1 現有選單的關係**：
- v1 規格（`PLAN.md` 第 4 節）規劃的三格選單是在 LINE Official Account Manager 手動設定，按鈕都是文字指令（「查詢淨值」「我的標的」「搜尋訂閱」）。
- LINE 的顯示優先順序是：個別使用者的 API 選單 > API 預設選單 > Official Account Manager 的預設選單。因此第一階段的 API 選單一上線就會蓋過 v1 選單，**不需要先刪**；但建議上線後到 Official Account Manager 把 v1 選單停用，避免日後誤以為改那邊會生效。
- 兩種工具建立的選單彼此不能互相編輯，之後一律只在 repo 維護。
- LIFF 打不開時（例如 LINE 版本過舊），文字指令「我的標的」「訂閱 …」照常可用。

**歡迎訊息（`follow` 事件）同步調整**：
- 第一則：「歡迎加入法巴人壽淨值速報 💎 每個交易日中午後更新淨值。點下方選單『查詢淨值』看速報，『管理訂閱』『搜尋標的』挑選你要追蹤的標的。」不放 LIFF 連結，也不列出全部文字指令（改由「說明」提供）。
- 第二則：7 檔精選速報（與 v1 相同），讓新朋友一加入就有內容可看。

### 3.11 使用統計與個人排行（v1 已完成）

v1 已上線（PR 6），第一階段只需補 LIFF 開啟次數。

**記錄**
- webhook 每收到一則文字或按鈕，就在 `stats/{台北日期}` 以 `FieldValue.increment` 累加：
  - `counts.{指令}`：各指令次數
  - `users.{userId}.{指令}`：每人各指令次數
- 加好友記在 `follows`，封鎖記在 `unfollows`。
- 指令代號：`nav` 淨值、`sub` 訂閱、`product` 商品、`link` 連結、`mine` 我的標的、`unsub` 取消訂閱、`query` 直接查代號、`place` 放在、`help` 說明、`other` 其他。
- 按鈕歸類：加入算訂閱，移除算取消訂閱，選商品算放在。「統計」本身不記錄。
- 先回覆，再於回應 HTTP 200 之前寫入（符合 §4 寫入時機）。寫入失敗只寫 log，不影響回覆。

**查看**
- 只有 `ADMIN_USER_ID` 輸入「統計」才回覆，「統計 30」查 30 天，預設 7 天，最多 90 天。其他人輸入「統計」照一般指令處理。
- 回覆內容：
  - 日期區間
  - 好友數：LINE Insight API，取最近一天已算好的值，取不到顯示「—」。另列期間淨增（follows − unfollows）
  - 查詢人數：期間內 `users` 鍵的聯集
  - 淨值、訂閱、商品、連結、我的標的的次數與人數；其他指令有發生才列
  - 今日淨值的次數與人數
  - 最常被訂閱的前 5 名：讀 `users/*`，月撥現與轉投入算同一檔，整個商品另計
  - 👥 查詢排行：每人各指令次數，依總次數排序，最多 20 人。顯示名稱查詢時用 getProfile 取得，查不到就顯示 userId 後四碼。管理者自己標「（你）」
- 每週活躍人數，就是「統計 7」裡的查詢人數。

**第一階段補充**
- LIFF 每次開啟時，`POST /api/me/opened` 累加 `liffOpens` 與 `users.{userId}.liff`，「統計」多一行「LIFF 開啟：N 次／M 人」。

## 4. 非功能需求

| 項目 | 要求 |
|---|---|
| 回覆速度 | webhook 回覆 < 1 秒（只讀 `snapshots/latest` 與 `users/{id}`）；LIFF 首頁 < 2 秒 |
| 寫入時機 | `stats`、`lastActiveAt` 與 LINE reply 並行送出，並在回應 HTTP 200 之前 `await` 完成（Cloud Run 回應後會降 CPU，不能留背景寫入） |
| 成本 | Google Cloud 每月預算告警 NT$100（不含 LINE 方案費） |
| 推播額度 | 所有推播都經過同一個額度檢查函式（`pushLog` + quota API），沒有其他推播路徑 |
| 個資 | 只存 LINE userId、LIFF 取得的顯示名稱、訂閱、提醒、付費紀錄、每人指令次數與比爾的備註；付費紀錄不存卡號。統計排行的顯示名稱查詢時才向 LINE 取得，不寫入資料庫，只回覆給管理者 |
| 監控 | 績效全數失敗、額度達 80%：有速報時附在當日速報最後；當日未達更新門檻時，附在 13:30 的失敗通知中。都不另外推播 |
| 測試 | 解析器以存檔的官網 HTML（Big5）做單元測試；每個 adapter 都要有 fixture；`series` 寫入、提醒的重新啟用、付費推播的冪等都要有單元測試 |

---

## 5. 分階段工作項目與驗收

### 第零階段：v1 做穩（進行中）

- [ ] 連續 4 週，每個交易日 13:30 前更新成功、無漏推
- [ ] `navs/{date}` 每日歸檔正常
- [ ] 建立 LINE Login Channel（與 Messaging API Channel 同一個 Provider）與 LIFF App

### 第一階段：查詢體驗（約 2 週）

- [ ] 實測 DMA 績效頁，存 fixture，定欄位對應
- [ ] 績效抓取寫入 `snapshots/latest.perf`（`perfDone` 一天一次，速報後執行）
- [ ] `series/{code}` 在淨值日期推進時追加
- [ ] **警語設定化：`config/app.disclaimers` 依 `/Users/apple/compliance/outputs` 檢核表填好**
- [ ] `src/api`：ID token 驗證與快取、`/api/funds`、`/api/funds/:code`、`/api/me`、`PUT /api/me/subs`（與文字指令共用寫入函式）
- [ ] LIFF `/`、`/search`、`/fund/:code`；Firebase Hosting rewrites
- [ ] 「淨值」回覆維持一則速報（不附連結）、單檔查詢加績效
- [ ] Rich Menu（第 3.10 節）：設計圖、`assets/rich-menu/rich-menu.json`、`deploy/rich-menu.sh`，設為 API 預設選單；停用 Official Account Manager 的 v1 選單
- [ ] 歡迎訊息改為引導使用選單（第 3.10 節）
- [x] `stats` 每日統計：v1 已完成（§3.11）
- [ ] `stats` 補記 LIFF 開啟次數（`liffOpens`、`users.{userId}.liff`），「統計」回覆加一行
- 驗收：比爾從 Rich Menu 開 LIFF 完成搜尋、訂閱（含整組與整個系列），文字指令「我的標的」看得到同樣結果；聊天室所有回覆都不含 LIFF 連結；新加好友看到的是新選單與新歡迎訊息；單檔頁走勢與績效與官網逐欄比對 5 檔，數字一致；警語逐條對照檢核表

### 第二階段：比較與提醒（約 1 到 2 週）

- [ ] `/compare` 比較排行
- [ ] `alerts/{userId}`、`/alerts` 設定頁、每日評估、`armed` 重新啟用
- [ ] 置頂顯示與 `DELETE /api/me/alert-hits`
- 進入條件：v1「統計」跑滿 4 週後，依實際的好友數、每週查詢人數與次數再定門檻（比爾 2026-12-14 決定）
- 驗收：設一條必然觸發的提醒，隔天打「淨值」會在速報前多一則提醒且只出現一次，沒有提醒時只回一則速報；淨值持續低於門檻時不再重複提醒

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
- [ ] 第二階段的啟動門檻：v1「統計」跑滿 4 週後，看實際數字再定
- [ ] 第三階段優先哪 2 到 3 家保險公司
- [ ] 付費推播的收款方式
- [ ] Rich Menu 設計圖（三格文字與配色，第一階段開工時確認）

開工時實測：

- [ ] DMA「基金績效」頁的網址、編碼、表格結構，以及含撥回與不含撥回的呈現方式（流程見第 3.1 節）

已確認：

- [x] LINE Login Channel 與 Messaging API Channel 建在同一個 Provider（2026-12-14 比爾同意，下同）
- [x] LIFF 改由 Rich Menu「管理訂閱」「搜尋標的」開啟，「淨值」回覆維持一則乾淨速報，取消拆兩則（2026-12-14 r3）
- [x] 補 Rich Menu 說明：版面、按鈕動作、圖片規格、與 v1 選單的關係（第 3.10 節）
- [x] 使用統計與個人查詢排行提前在 v1 做，只有管理者看得到（第 3.11 節）
- [x] 提醒觸發後，淨值跨回門檻另一側才重新啟用
- [x] 付費名單存 `adminNote` 與 LIFF 顯示名稱
- [x] 警語檢核表位置：比爾 Mac 上 `/Users/apple/compliance/outputs`
- [x] 官網有現成績效欄位；全部期間都抓，含撥回與不含撥回兩組都要
- [x] 不回補歷史淨值、不自算報酬率
- [x] 好友端不推播；主動推播保留作為付費項目
- [x] 個人專案，主要使用者是業務員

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

## 附錄：r3 修訂紀錄（2026-12-14）

| 項目 | 處理 |
|---|---|
| LIFF 入口 | 不再以連結放進聊天室，改由 Rich Menu「管理訂閱」「搜尋標的」開啟（§3.3、§3.10） |
| 「淨值」回覆 | 取消拆兩則，維持一則乾淨速報；提醒命中時才於速報前加一則（§3.4、§3.6、§5） |
| Rich Menu | 新增 §3.10：三格版面、按鈕動作、圖片規格、API 建立方式、與 v1 選單的優先順序 |
| 歡迎訊息 | 改為引導使用選單，第二則附 7 檔精選（§3.10） |
| 使用統計 | v1 已實作，`stats/{日期}` 改為 `counts`／`users`（每人各指令次數），不另存 `activeUsers`；新增 §3.11 個人排行（只有管理者看得到）；第一階段只補 LIFF 開啟次數；第二階段門檻改為統計跑滿 4 週後再定 |
