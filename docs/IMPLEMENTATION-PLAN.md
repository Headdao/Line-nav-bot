# v2 實作計劃（r6）

最後更新：2026-12-17 晚（r6：新增第 7 節績效走勢；r5：v2 法巴段全部完成並已上線，PR 39–43 收尾；r4：聚焦清單改為固定 8 檔輪替；r3：13 個 PR 全部合併，新增第 6 節「進度與剩餘項目」；r2 依比爾貼上的 PR 17 審查意見修訂，修訂紀錄見文末）
依據：`docs/SPEC-v2.md`（r10）、`docs/LIFF-DESIGN.md`、LIFF 頁面示意 https://claude.ai/artifact/B9axZsBadVCdAR1zAJE3KD

> 比爾 2026/12/16 核准（PR 17）。**v2 法巴段已全部完成，2026/12/17 14:45 正式上線。** 目前進度和還沒做的事見**第 6 節**。

---

## 0. 開工前比爾要先做的事

1. **建 LINE Login Channel**：要建在 Bot 的 Messaging API Channel 同一個 Provider 底下（SPEC §1.1）。
2. **在 LINE Login Channel 底下建 LIFF App**：
   - size 選 `Full`
   - scope 勾 `openid`、`profile`
   - **開啟 `Share target picker`**（分享圖卡 PR 9 要用，沒開 `liff.shareTargetPicker()` 會不能呼叫）
   - Endpoint URL 填 `https://line-nav-bot.web.app`
   - 建好後把 LIFF ID 和 Login Channel ID 給我
3. **開啟 Firebase Hosting**：在 `line-nav-bot` 專案開啟即可。PR 5 之前，Mac 上要裝好 `firebase-tools` 並完成 `firebase login`。
4. ~~提供警語條文~~：比爾 12/17 依合規檢核表給了統一警語（`UNIFIED_DISCLAIMER`）。對外文字一律不寫「個人整理」「非官方」。
5. **在 Mac 上跑實測腳本**：這個 container 連不到 cardif.moneydj.com 和 life.cardif.com.tw，所以實測要在你的 Mac 上跑。PR 1、PR 10、PR 11 各附一支腳本，跑完把 fixture 檔 commit 上來即可。
6. ~~確認起始 8 檔聚焦標的~~：比爾 12/16 定案沿用示意稿 8 檔（第 4 節第 8 點），不需另外提供。

---

## 1. 第一階段：查詢體驗（樂觀估計約 2.5 週，PR 1 實測後校準）

每個 PR 都有單元測試，合併前由比爾 code review。順序依照相依關係排。
**這段期間所有新功能只對比爾一人開放**；其他好友的選單、歡迎訊息、文字指令行為都不變，直到第 3 節的正式上線。

### PR 1：實測腳本與 fixture
- `scripts/fetch-fixtures.ts`：抓 2 到 3 檔 DMA 的以下頁面，存到 `test/fixtures/`。挑的檔案要涵蓋月撥現、季或年撥現（如果有）、累積型：
  - 帳戶頁
  - 基金績效頁（含撥回、不含撥回）
  - 撥回紀錄頁
  - 淨值頁 `mcp02.djhtm` 的完整歷史列
- 比爾在 Mac 上執行一次，回報結果。
- 我依 fixture 確認以下幾點，寫回 SPEC §3.1 的「實測結果」：
  - 編碼
  - 表格結構
  - 含撥回和不含撥回在頁面上怎麼呈現
  - 撥回金額和基準日從哪裡取得
- **兩個 Go／No-Go 檢查**，結果決定 PR 2、PR 3 的做法：
  1. 績效頁和撥回紀錄頁能不能用純 HTTP（現有的 `fetchBig5`）拿到資料表。如果資料是 JS 動態載入（DataTables／AJAX），改找背後的資料網址；真的只能靠瀏覽器渲染時，先回報比爾，再決定 `nav-scraper` 要不要改用 headless 瀏覽器（映像檔和記憶體都會變大）。
  2. 淨值頁的歷史列夠不夠回推到「上一次撥回基準日」，特別是季撥或年撥的標的。
- 不改線上行為。

### PR 2：績效與撥回解析（純函式）
- `src/scraper/perf.ts`：解析全部期間的績效，含撥回、不含撥回各一組；依表頭文字定位欄位。
- `src/scraper/dist.ts`：解析當次撥回金額和基準日。
- `src/core/dist.ts`：撥回率 = 撥回金額 ÷ 基準日淨值。基準日淨值依序取自：
  1. `history/{code}`
  2. 淨值頁歷史列
  3. 兩者都查不到時，撥回率顯示「—」，並附「基準日淨值待更新」，不猜數字。
- 測試全部用 PR 1 的 fixture。
- 不改線上行為。

### PR 3：每日淨值保留與績效寫入（Job）
- **先修 `saveSnapshot()` 的整份覆寫**：v1 的 `src/job/firestore-store.ts` 用 `snapshotRef.set({ funds, ...meta })`，沒有 merge，重跑時會把 `perf` 洗掉。改成 `set(..., { merge: true })`，或明確把既有的 `perf` 讀回來一起寫；加一個「重跑速報後 `perf` 仍在」的測試。
- **資料格式照 SPEC §2.1**：`snapshots/latest.perf` 是頂層欄位，`perf[code]` 裡含績效和 `dist`（撥回不另開頂層欄位）。
- `history/{code}`（SPEC §2.3）：
  - 淨值日期往前推進時追加一筆
  - 同一日期淨值被更正時覆寫該筆
  - 永不刪除
  - **一次性承接**：把 v1 已每日存的 `navs/{date}` 匯入 `history/{code}`（`scripts/backfill-history.ts`，比爾在 Mac 上跑一次）
- 速報送出後，執行績效和撥回抓取，寫入 `perf`：
  - 用 `runs/{date}.perfDone` 控制一天只抓一次。
  - 單檔失敗時沿用前一次的資料。
  - 全部失敗時，沿用 v1 的 `pendingNotices`，在比爾隔天的速報最後加一行提示。
- **逾時**：目前 `deploy-scraper.sh` 是 `--task-timeout 600`（10 分鐘）。約 150 檔的績效頁加撥回頁，用有上限的併發抓取（例如同時 4 檔），`history` 用 `db.getAll` 一次讀、`WriteBatch` 分批寫。PR 3 量實際耗時，超過 6 分鐘就把逾時調到 1200 秒。
- 部署：比爾在 Mac 上跑 `deploy/deploy-scraper.sh`。

### PR 4：警語設定化與 API
- `config/app.disclaimers`：存放比爾提供的條文。
  - v1 速報頁尾（`nav-scraper` 的每日推播，以及 webhook 的「淨值」回覆）和 LIFF 頁尾都改從這裡讀。
  - **兩個服務都要重新部署**：比爾跑 `deploy/deploy-scraper.sh` 和 `deploy/deploy-webhook.sh`，否則推播和查詢的頁尾會不一致。
- `src/api`，跟 webhook 同一個 Cloud Run 服務：
  - **路由**：`server.ts` 加一層路由，只有 webhook 路徑走 LINE 簽章驗證；`/api/**` 走 ID token 驗證。
  - ID token 驗證：向 LINE verify，結果快取到 token 的 exp。`deploy-webhook.sh` 加上 `LINE_LOGIN_CHANNEL_ID` 環境變數。
  - `GET /api/config`：`disclaimers`、`perfPeriods`、`liffId`（公開，`Cache-Control: max-age=300`）。
  - `GET /api/funds`：全部標的摘要（公開，`max-age=300`）。
  - `GET /api/funds/:code`：完整 `perf`、`dist`、同組代號、`history`（淨值紀錄）、前一日漲跌（公開，`max-age=300`）。
  - `GET /api/me`、`PUT /api/me/subs`：整批取代 codes、series、placement，跟文字指令共用同一個寫入函式。
  - `POST /api/me/opened`：記 LIFF 開啟次數（SPEC §3.13）。
  - **`/api/me*` 一律回 `Cache-Control: private, no-store`**，避免 Firebase Hosting 的 CDN 快取到個人資料。
- 單檔文字查詢（例如「DMA100」）：
  - 加上 3 個期間的含撥回績效和當次撥回率
  - 下面附一行撥回警語（SPEC §0、§3.4）
  - 一次輸入多個代號時，同樣每檔都附績效（每檔多 2 行；超過 5000 字時沿用 v1 的分則規則）
  - 不附 LIFF 連結
- Cloud Run 記憶體：webhook 目前 256Mi，PR 4 先維持；PR 9 再調整。
- 部署：比爾跑 `deploy/deploy-scraper.sh` 和 `deploy/deploy-webhook.sh`。

### PR 5：LIFF 前端骨架與「我的標的」
- `liff/`：Vite + React + TypeScript，部署到 Firebase Hosting。
- `firebase.json` 的 `rewrites` **順序**：先 `/api/** → Cloud Run`，再 `** → /index.html`。否則從 Rich Menu 直接開 `/search`、`/focus` 會 404。
- 前端路由要等 `liff.init()` 處理完 `liff.state` 之後再導向。
- 設計 token 照 LIFF-DESIGN.md：色碼、字級、圓角、線條圖示。
- 這個 PR 做的頁面：
  - `/` 我的標的，依商品分組
  - 我的標的的編輯模式：移除單檔、取消整個商品
  - `/help` 使用說明
  - `/focus` **先放佔位頁**（「聚焦標的準備中」），PR 12 才換成正式頁，避免比爾測 Rich Menu 第 4 格時遇到 404
- 每次開啟呼叫 `POST /api/me/opened`。
- 切換頁面時同步更新網址，讓 Android 的返回鍵回到上一頁。
- 部署：比爾跑新的 `deploy/deploy-liff.sh`。

### PR 6：單檔頁
- `/fund/:code`：
  - 開場區：當日淨值完整顯示，含前一日漲跌。**RR 等 PR 10／PR 11 有資料後才顯示**，在那之前不顯示這一欄。
  - 當次撥回卡：完整顯示；下一次基準日 PR 10 之前先顯示「—」
  - 摘要卡：績效、淨值紀錄
  - 子頁：`/fund/:code/perf`、`/fund/:code/nav`（淨值紀錄來自 `history`）
  - **同組合併的代號**（例如月撥現／轉投入）績效不同時，績效卡和子頁上方放一個切換器，在同組代號之間切換
  - 「所屬商品與提醒」卡：
    - 所屬商品：單選，決定這檔顯示在哪個商品區塊（`placement`），跟文字指令一致
    - 取消訂閱
    - 提醒列等 PR 13 再出現
- 官網淨值頁按鈕。

### PR 7：搜尋訂閱
- `/search`：
  - 用名稱、代號、投信搜尋，每列有訂閱按鈕
  - 「依商品訂閱」：每個商品可整批訂閱
- 合併列示的同組代號，訂閱一次就是整組，跟文字指令的行為一致。

### PR 8：Rich Menu（只綁比爾一人）
- `assets/rich-menu/`：
  - 四格圖片，2500×843。PNG 由我在本機用 HTML 輸出後 **commit 進 repo**，部署時不需要瀏覽器
  - `rich-menu.json`
- `deploy/rich-menu.sh` 分兩種模式：
  - `test`：建立選單、上傳圖片，**只綁定給比爾**（`ADMIN_USER_ID`）。PR 8 只跑這個模式。
  - `launch`：設為所有人的預設選單、刪除舊的 API 選單。PR 13 正式上線時才跑。
- **歡迎訊息這個 PR 不改**：新好友在正式上線前看到的仍是 v1 選單，引導去點四格選單會對不上。新版歡迎訊息的程式在 PR 8 先寫好，用 `config/app.v2Launched` 開關控制，預設關閉；文案用新版四格的按鈕名稱（查詢淨值、我的標的、搜尋訂閱、聚焦標的）。
- 「統計」回覆多一行「LIFF 開啟：N 次／M 人」（資料來自 PR 5 的 `POST /api/me/opened`）。

### PR 9：分享圖卡（比爾 12/16 決定提前）
- **產圖**：`src/cardgen/`，用 satori + @resvg/resvg-js 在同一個 Cloud Run 服務產生 1080×1350 PNG。
  - 中文字型用子集化的 Noto Sans TC，打包進映像檔。
  - **webhook 記憶體調到 512Mi**（目前 256Mi 會 OOM），`deploy-webhook.sh` 一併改。
- **圖片網址**：shareTargetPicker 的圖片必須是 LINE 抓得到的公開 HTTPS 網址。
  - 建一個 Cloud Storage bucket（`line-nav-bot-cards`），設 30 天 lifecycle 自動刪除。
  - 只開放這個 bucket 的物件公開讀取；檔名用內容雜湊，猜不到也不含個人資料。
  - Cloud Run 的服務帳號給這個 bucket 的寫入權限。
  - 以上設定寫進 `deploy/deploy-cards.sh`，比爾跑一次。
- **快取鍵**：版本前綴 + 代號 + 兩個開關狀態 + 淨值日 + 績效日 + 撥回基準日。PR 10 加上下一次基準日時，版本前綴從 `v1` 升到 `v2`，舊圖就不會被沿用。
- 圖卡內容照示意稿：帳戶名、淨值和日期、當次撥回率、下一次基準日、一年報酬（含／不含撥回）；底部只印一行資料來源。下一次基準日在 PR 10 之前先不顯示。
- LIFF `/fund/:code/share`：預覽、兩個開關（當次撥回、一年報酬）、警語訊息預覽（警語來自 `GET /api/config`）。
- 「傳給 LINE 好友」：shareTargetPicker 一次送出兩則，第一則圖卡、第二則公版警語（不能關閉）。
  - `liff.isApiAvailable('shareTargetPicker')` 為 false 時（例如 LINE 版本太舊），按鈕改成提示「請更新 LINE」，並保留下面的儲存方式。
- 「儲存圖片」：LINE 內建瀏覽器（特別是 iOS）通常不能直接下載，所以改成：
  - 全螢幕顯示圖片，提示「長按圖片儲存」
  - 另附「用外部瀏覽器開啟」（`liff.openWindow({ external: true })`）
- 「儲存圖片」旁邊放「複製警語」。

**第一階段驗收**（SPEC §5）：
- 比爾從（只綁給他的）Rich Menu 開 LIFF，完成搜尋和訂閱，包括整組和整個商品；文字指令「我的標的」看得到同樣的結果。
- 聊天室的所有回覆都不含 LIFF 連結。
- 抽 5 檔，單檔頁的績效跟官網逐欄比對，數字一致。
- 警語逐條對照檢核表。
- 用另一個 LINE 帳號確認：其他好友的選單和歡迎訊息仍是 v1。

---

## 2. 第一階段後：配息基準日、月報、聚焦標的（約 1 到 1.5 週）

### PR 10：投資帳戶介紹 PDF 與配息基準日
- **先實測**：比爾在 Mac 上跑 `scripts/fetch-profile-fixtures.ts`，確認以下幾點，並存 2 到 3 份 PDF 當 fixture：
  - 帳戶頁上投資帳戶介紹 PDF 的連結位置
  - PDF 是不是文字型（不是掃描圖）
- 每檔掃一次 PDF，取出配息基準日規則和基本資料，存進 `profiles/{code}`。
- **欄位有「（註 N）」時，連同註一起抓**（比爾 12/16）：
  - 註的全文和註底下的表格（例如歷次每單位撥回金額）存進 `profiles/{code}.notes`（SPEC §2.7、§3.10）。
  - 基準日規則可能只寫在註裡（例如「有（註 3）」），`distRule` 要連註一起找。
  - 實測 fixture 至少挑一份有註和註下表格的 PDF（例如聯博環球穩健 DMA003／004）。
  - LIFF 帳戶基本資料卡在欄位下方用小字列出引用的註，表格照原表呈現。
- 用台灣交易日曆推算下一個基準日，跨年和假日都要算對。
  - `src/core/calendar.ts` 的假日表目前只到 2027 年。推算碰到沒有假日表的年份時，在比爾的每日推播加一行「請補 20XX 年假日表」。
- 每月比對 PDF 的 hash，有變動才重掃（撥回率每年 10 月可能調整）。
- 補上之前留空的地方：
  - 單檔頁、分享圖卡的下一次基準日
  - 單檔文字查詢多一行下一次基準日
  - 分享圖卡快取鍵版本升級
- 單檔頁開場區開始顯示 RR（如果 PDF 有）。

### PR 11：帳戶月報解析
- **範圍只解析聚焦清單的月報**（比爾 12/16 定案，固定 8 檔，每月輪替換上的帳戶也一起解析）；不在清單的帳戶，單檔頁的「帳戶基本資料」卡用 PR 10 的 `profiles/{code}.fields`。
- 每月 15 日以後檢查並解析月報 PDF，結果存進 `labels/{account}`。
- 先實測月報的網址規則和格式，存 2 到 3 份 fixture，不同投信各一份；實測一樣要在比爾的 Mac 上跑。
- 月報有差異時，附在比爾的每日推播裡。

### PR 12：聚焦標的
- 聚焦清單存在 `settings/focus.codes`，起始 8 檔沿用示意稿：台灣金贊（DMA083／084／127）、台灣新益（DMA052／053／126）、好勢承雙（DMA124／125）、趨勢得利（DMA112／113）、趨勢創新（DMA100／048）、前瞻趨勢（DMA101／102）、環球得利（DMA071／072）、前瞻風控（DMA103／104）。
- 每月跟月報解析一起跑：清單固定 8 檔，清單外帳戶的訂閱人數超過清單中最少的那檔就輪替（比爾 12/17 改，原為只增不減）；換上換下附在比爾的每日推播裡。
- 標示規則表：特色徽章、辣度、保存方式、過敏原；比爾可以用 `labelOverrides` 覆寫。
- LIFF 頁面：
  - `/focus` 正式頁（取代 PR 5 的佔位頁），含卡片和篩選
  - 單檔頁的類全委標示摘要卡和子頁，帳戶基本資料收在標示裡
  - 不在聚焦清單的帳戶，單檔頁把帳戶基本資料顯示成一般卡片
- **單檔文字查詢不加 LIFF 連結**：SPEC §3.11.2 原本寫「加一行辣度與 LIFF 連結」，已改成只加辣度那一行（PR 17 一併修正 SPEC）。

---

## 3. 第二階段與正式上線

### PR 13：到價提醒（上線前最後一個）
- **範圍只做淨值高於／低於**（`navAbove`、`navBelow`）。SPEC §2.5 的另外兩種（`distRateChange` 撥回率變動、`newFund` 新標的）留到上線之後視需求再做（比爾 12/16 定案）。
- `alerts`、每日評估、跨回門檻另一側才重新啟用、單檔頁提醒設定、我的標的頁頂的提醒卡。

### 正式上線檢查清單（PR 13 驗收後，比爾說上線才做）
1. 跑 `LIFF_ID=2013230733-FeEiBPhA bash deploy/rich-menu.sh launch`：四格選單設為所有人的預設選單，刪除舊的 API 選單。
2. 到 LINE Official Account Manager 停用 v1 選單。
3. 把 `config/app.v2Launched` 打開，切換成新版歡迎訊息。
4. 解除比爾一人限定的測試綁定。
5. 確認 LINE Developers Console 裡的 LINE Login Channel 已設為 **Published**（Developing 狀態下非開發者開 LIFF 會出現 400）。
6. 用一個非比爾的 LINE 帳號，從封鎖再加好友，實際走一次：歡迎訊息 → 四格選單 → LIFF 每一頁 → 分享圖卡。
7. 對外發宣傳圖卡（QR code 加好友 @navdaily）。

### 之後視需求
- 另外兩種提醒、比較排行、付費推播、其他保險公司的 adapter。

---

## 4. 決策紀錄（已全部定案）

### 已定案
1. **Rich Menu 上線時機（比爾 12/16）**：全部準備好再一起上。PR 8 只綁比爾一人測試；其他好友照舊使用 v1 選單和文字指令；PR 13 驗收後跑第 3 節的上線檢查清單。
2. **分享圖卡提前（比爾 12/16）**：移到第一階段，排在 PR 9。
3. **到價提醒（比爾 12/16）**：功能完整後再一起上線。原本「v1 統計跑滿 4 週再決定是否做提醒」的進入條件不再適用。
4. **LIFF 網域（比爾 12/16）**：用 Firebase 預設網址（line-nav-bot.web.app），不另開自有網域。
5. **前端框架（比爾 12/16）**：Vite + React + TypeScript。

6. **月報解析範圍（比爾 12/16）**：只解析聚焦清單（固定 8 檔，每月輪替換上的也解析）。其他帳戶的基本資料用 PR 10 投資帳戶介紹 PDF 的內容。
7. **到價提醒範圍（比爾 12/16）**：PR 13 只做淨值高於／低於；撥回率變動和新標的通知上線後視需求再做。
8. **起始 8 檔聚焦標的（比爾 12/16）**：沿用示意稿，台灣金贊（DMA083／084／127）、台灣新益（DMA052／053／126）、好勢承雙（DMA124／125）、趨勢得利（DMA112／113）、趨勢創新（DMA100／048）、前瞻趨勢（DMA101／102）、環球得利（DMA071／072）、前瞻風控（DMA103／104）。

---

## 5. 時程估計（推測，樂觀）

| 階段 | PR | 估計 |
|---|---|---|
| 第一階段 | 1 到 9 | 約 2.5 週，含等實測和部署的時間；PR 1 實測後校準 |
| 第一階段後 | 10 到 12 | 約 1 到 1.5 週 |
| 第二階段 | 13 | 約 3 到 5 天 |

- 9 支 PR 裡有未知的爬蟲實測、完整的 React LIFF、satori 產圖和 Cloud Storage 設定，2.5 週偏樂觀。PR 1 的 Go／No-Go 結果出來後會重估；如果績效頁要靠瀏覽器渲染，第一階段至少多 3 到 5 天。
- 每個 PR 部署都是比爾在 Mac 上執行腳本；我在 PR 說明裡寫清楚要跑的指令。

---

## 6. 進度與剩餘項目（2026-12-17 晚更新：v2 法巴段完成、已上線）

### 6.1 計劃 PR 對照（全部已合併）

| 計劃 PR | 內容 | repo PR | 狀態 |
|---|---|---|---|
| 1 | 實測腳本與 fixture | #18（fixture 在 #27） | 已合併、比爾已實測 |
| 2 | 績效與撥回解析 | #27 | 已合併 |
| 3a | 每日淨值保留、snapshot 不覆寫 perf | #19 | 已合併、已部署 |
| 3b | 每日績效寫入、文字查詢加績效與撥回率 | #28 | 已合併、已部署 |
| 4 | 警語設定化與 API | #20 | 已合併、已部署 |
| 5 | LIFF 骨架與「我的標的」 | #21 | 已合併、已部署 |
| 6 | 單檔頁 | #22 | 已合併、已部署 |
| 7 | 搜尋訂閱 | #23 | 已合併、已部署 |
| 8 | Rich Menu（只綁比爾）、歡迎訊息開關 | #24 | 已合併；要跑過 `rich-menu.sh test` 才算綁好（見 6.2 第 5 點） |
| 9 | 分享圖卡 | #25 | 已合併、已部署、比爾實測 OK |
| 10 | 投資帳戶介紹 PDF、配息基準日 | #29、#30（403 備援） | 已合併、已部署；雲端被擋，Mac 跑 105/105 |
| 11 | 帳戶月報解析 | #31 | 已合併、已部署 |
| 12 | 聚焦標的 | #32 | 已合併、已部署 |
| 13 | 到價提醒 | #26 | 已合併、已部署 |

計劃外的後續 PR（12/17）：

| repo PR | 內容 | 部署 |
|---|---|---|
| #33 | 計劃 r3、統一警語、聚焦排行只算單檔訂閱、`npm run admin` | scraper + webhook + LIFF |
| #34 | focus-reset 一併清辣度索引、錯誤原因記錄 | scraper |
| #35 | 警語只出現一次、放在最下方 | webhook + LIFF |
| #36 | LINE 連結預覽圖（og.png）與 og 標籤、聚焦頁標題斷行 | LIFF |
| #37 | 預覽圖手機位置調整 | LIFF |
| #38 | 聚焦標的固定 8 檔輪替（本計劃 r4） | scraper |
| #39 | 計劃 r4、2028 年假日表、每年 12/1～12/7 提醒補隔年假日表 | scraper + webhook |
| #40 | 聚焦標示「淨重」多代號帳戶逐一列出，例如「107 億台幣(DMA124)」；每個代號的月報各讀一次 | scraper + webhook + LIFF |
| #41 | 月報 PDF 存檔（私有 bucket `line-nav-bot-reports`，同內容不重存、生命週期降級） | scraper |
| #42 | 月報解析加中國信託、施羅德（中信資產配置是圖片，標示寫「請看月報原檔」）；幣別「美金」視同美元 | scraper + webhook |
| #43 | 排程中途出錯推「排程出錯」（同一天一次，附錯誤原因）；「抓取未完成」列出未更新代號 | scraper |

宣傳素材（不在 repo）：16:9 宣傳圖卡（三支手機、QR code 指向 `https://line.me/R/ti/p/@navdaily`）與 1200×630 預覽圖，放在共用資料夾 `line-nav-bot/promo/`。官方帳號 ID 已改為 **@navdaily**（12/17）；repo 內沒有寫死 ID。

### 6.2 比爾要做的事

上線前的待辦（部署 PR 31–38、驗收聚焦標的、統一警語寫入 Firestore、`focus-reset`、比爾帳號走一次流程、預覽圖檢查）都已完成。

還沒做完的：
1. **部署 PR 40–43**（還沒部署的話）：`git pull` 後跑 `bash deploy/deploy-scraper.sh`、`ADMIN_USER_ID=… LINE_LOGIN_CHANNEL_ID=2013230733 LINK_DOMAIN=n.headdao.tw bash deploy/deploy-webhook.sh`、`LIFF_ID=2013230733-FeEiBPhA bash deploy/deploy-liff.sh`。
2. **重跑一次月報**：部署後跑一次 `FORCE=1,MONTHLY=1`（`jobs update` → `jobs execute --wait` → `--remove-env-vars FORCE,MONTHLY`），讓分代號淨重、中信與施羅德的標示、月報存檔立刻生效。12/17 17:32 那次失敗是 moneydj 保單頁暫時全空，與程式無關。
3. **淨值歷史回補（選擇性）**：`scripts/backfill-history.ts` 先不加 `--write` 看一次，再加 `--write` 寫入；不跑的話淨值紀錄從上線日起算。
4. **待回覆**：一年波動／辣度要不要也像淨重一樣分代號列出。

### 6.3 正式上線（2026-12-17 14:45 完成）

1. ✓ `LIFF_ID=2013230733-FeEiBPhA ADMIN_USER_ID=… bash deploy/rich-menu.sh launch`：四格選單設為所有人的預設選單。
2. ✓ LINE Official Account Manager 停用 v1 選單與加入好友歡迎訊息。
3. ✓ 打開 `config/app.v2Launched`，切換成新版歡迎訊息（兩則：說明文字＋7 檔預設速報，比爾選擇保留 7 檔）。
4. ✓ 解除比爾一人限定的測試綁定。
5. ✓ 非比爾帳號實測：好友開 LIFF 出現 HTTP 400，原因是 LINE Login Channel（2013230733）還在 Developing。**LINE Login Channel 必須設為 Published**，否則只有開發者帳號能用 LIFF。
6. 對外發宣傳圖卡（QR code 加好友 @navdaily）：素材在共用資料夾 `line-nav-bot/promo/`，由比爾決定時機。

### 6.4 每月例行（上線後）

- **投資帳戶介紹 PDF**：life.cardif.com.tw 擋 Cloud Run（HTTP 403）。每月被擋時比爾會收到一次通知，在 Mac 上跑 `cd ~/Line-nav-bot-repo && GOOGLE_CLOUD_PROJECT=line-nav-bot npm run profiles:local`。
- **帳戶月報**：每月 15 日起自動檢查；28 日起還沒有上個月月報的帳戶會通知。
- **假日表（每年一次）**：12/1～12/7 速報連續一週提醒補隔年假日表；把人事行政總處的辦公日曆表傳給 Claude 即可。
- **聚焦清單**：固定 8 檔。每月 15 日後，清單外帳戶的單檔訂閱人數（整個商品訂閱不算；至少 3 人，`settings/focus.minCount` 可調）超過清單中最少的那檔就輪替，人數相同不換，換上換下都在速報通知（比爾 2026/12/17）。換上的帳戶若是目前 7 家投信（貝萊德、台新、復華、安聯、富達、中國信託、施羅德）以外，月報會讀不到，要再加一個版面解析器。

### 6.4a 異常怎麼通知比爾（12/17 盤點，PR 43 後）

| 情況 | 通知方式 |
|---|---|
| 淨值八成以上更新 | 推速報；每檔附淨值日期 |
| 13:30 還不到八成 | 推「抓取未完成」，列出未更新代號（最多 30 個） |
| job 中途出錯（例如保單頁全空，等 90 秒重抓仍空白；或被官網安全驗證擋下，不重抓） | 推「排程出錯」加錯誤原因，同一天一次；手動 FORCE 不推 |
| 每週商品掃描：新商品、標的新增或下架、清單外新 DMA | 附在當天速報 |
| 績效全部失敗、投資帳戶介紹 PDF 全部失敗或被擋、基準日規則變動 | 附在下一則速報（被擋每月一次） |
| 月報缺欄位 | 附在下一則速報，同一份檔只通知一次 |
| 月報下載或解析失敗 | 每天重試；28 日起還沒有上個月月報才通知 |
| 只記 log、不通知 | 速報已送出後剩下沒更新的、官網商品清單讀不到、部分績效或 PDF 失敗、月報存檔失敗 |

### 6.5 延後或未做的項目（上線後視需求）

| 項目 | 說明 | 來源 |
|---|---|---|
| 只記 log 的異常改成通知 | 見 6.4a 最後一列；目前比爾看不到，需要時再補 | 12/17 盤點 |
| 覆寫值與月報差太多時提醒 | `labelOverrides` 的值跟新月報數字差距大時通知比爾 | SPEC §3.11.3 |
| ~~月報 PDF 存檔~~ | 已做（比爾 12/17）：私有 bucket `line-nav-bot-reports`，`reports/{yyyy-mm}/{代號}.pdf`，同內容不重存，90 天轉 Coldline、365 天轉 Archive | SPEC §3.11.4 |
| 其他投信的月報版面 | 目前 7 家（12/17 加中國信託、施羅德；中國信託的資產配置是圖片，讀不到）；還沒有：摩根、聯博、霸菱、富蘭克林華美、元大、群益、景順、國泰、柏瑞、瀚亞、野村、永豐、華南永昌等，聚焦清單換上時再加 | PR 31 |
| 撥回率變動、新標的提醒 | 到價提醒以外的兩種（`distRateChange`、`newFund`） | SPEC §2.5、本計劃第 4 節第 7 點 |
| 付費推播 | 主動推播給朋友，月費制；需比爾決定方案（中用量 NT$1,000／3,000 則） | SPEC、ROADMAP |
| 比較排行 | 依撥回率、績效排序比較 | ROADMAP 第二階段 |
| 其他保險公司 | adapter 架構，先 2 到 3 家試點 | ROADMAP 第三階段 |
| 短名覆寫（LINE 指令） | v1 PLAN §11 第 4 項，未做 | v1 PLAN |
| 標示覆寫的介面 | 目前只能在 Firestore 主控台改 `labelOverrides`，沒有 LINE 指令或後台頁 | PR 32 |
| ~~2028 年假日表~~ | 已補（比爾 12/17 提供 117 年日曆表）。每年 12/1～12/7 速報會連續提醒補隔年的表，過了年還沒補則每天提醒 | PR 10 |

---

## 7. 績效走勢（比爾 2026/12/17，SPEC-v2 §3.14）

設計稿：`docs/mockups/績效走勢_單檔頁示意.html`。三個 PR，依序做，每個都先貼 review 再合併。

### PR T1：回補淨值與撥回歷史
- `src/scraper/fetch.ts`：`fetchNavRange(code)` 抓 `mcp02_{code}_0_2000-1-1_{今天}.djhtm`，用現有 `parseNavPage`。
- `scripts/backfill-full.ts`（`npm run backfill:full`，加 `--write` 才寫入，`--codes` 指定代號）：全部追蹤代號，每個代號各自抓；每次間隔 3 秒，404 或空表重試 2 次；與 `history/{code}` 依日期合併；同時讀 `mcp04` 寫 `dists/{code}`。印出每檔筆數、起訖日、失敗清單。
- 每日績效工作：讀到的 `mcp04` 整份寫進 `dists/{code}`（沒變不寫）。
- 每日排程自動回補還沒補過的代號（一天最多 10 檔，`snapshots/latest.backfilled`），新上架的代號隔天補上：放在速報推播與 `saveSnapshot` 之後執行（同 `updatePerf`／`updateMonthly`），失敗只記到下次重試，不影響 12:15 的速報。
- `dists` 日期用 `YYYY/MM/DD`、缺淨值存 `null`；轉投入空表改用同組撥現代號（SPEC §3.14.2）。
- `src/core/trend.ts`（原排在 T2，提前到 T1 才能驗算）：區間期初、含／不含撥回。
- 淨值頁解析改成讀左右兩張表（自訂區間頁的 809 筆分在兩張表）。
- 測試：fixture 存 DMA112 的自訂區間頁、`mcp03`、`mcp04`，6 個區間的含／不含撥回都與官網績效頁相同。
- 部署：scraper；比爾跑一次 `npm run backfill:full -- --write`（約 15 分鐘）。

### PR T2：API 與每日核對
- `GET /api/funds/:code` 加 `trend`；`history` 改只送最近 90 筆（SPEC §3.14.4）。
- 使用 T1 的 `src/core/trend.ts`（前端與每日核對共用）。
- 每日核對：算「近一年」「今年以來」與官網 `perf.withDist` 比對，差超過 0.05 個百分點通知比爾（同代號每月一次）。
- 部署：scraper + webhook。

### PR T3：LIFF 走勢卡
- 單檔頁：當次撥回之後放走勢卡，取代績效摘要卡；績效表格移到「顯示全部 ›」子頁（LIFF-DESIGN §5.15）。
- SVG 自己畫、區間按鈕、點圖查看、資料不足時退回表格。
- 累積型只顯示「報酬率」一條線（SPEC §3.14.5）。
- 淨值紀錄子頁改讀 `trend`，60 列一頁加「顯示更多」，頁尾說明改「從成立日起」。
- 部署：LIFF。

---

## 修訂紀錄

### r6（2026-12-17 晚）
- 新增第 7 節績效走勢（PR T1–T3）。比爾 12/17 決定要做走勢圖，先出設計稿；當次撥回維持第一張，走勢卡排第二；回補全部帳戶，不只聚焦 8 檔。
- 依比爾貼上的 PR 45 審查：`history` 不重複傳、淨值紀錄分頁；轉投入與累積型的撥回處理；月底推算與沒有期初的區間；新代號回補放在速報之後；依據改 r10。

### r5（2026-12-17 晚）
- v2 法巴段全部完成並已上線（12/17 14:45）。§6.1 加 #39–#43；§6.2 改成上線後剩餘待辦（部署 PR 40–43、重跑月報、辣度分代號待回覆）；§6.3 標記上線清單完成，補 LINE Login Channel 必須 Published；新增 §6.4a 異常通知一覽；§6.5 加「只記 log 的異常」。

### r4（2026-12-17）
- §6 更新：PR 31、32 已部署；加計劃外後續 PR #33–#38 對照、宣傳素材與 ID 改 @navdaily；6.2 加部署 PR 33–38、預覽圖檢查；6.3 加對外發宣傳圖卡。
- 比爾 12/17：聚焦清單改為固定 8 檔輪替，清單外帳戶的單檔訂閱人數超過清單中最少的那檔就換掉（原為只增不減）；SPEC §3.11 規則一併改。

### r3（2026-12-17）
- 13 個計劃 PR 全部合併；新增第 6 節：PR 對照、上線前比爾待辦、上線清單、每月例行、延後項目。
- 依比爾審查：補回「修訂紀錄」標題；`rich-menu.sh` 指令補 `LIFF_ID`；PR 8 註明要跑過 test 模式；警語本機路徑改成文字描述。
- 統一警語定稿、聚焦排行只算單檔訂閱（DMA085 事件）。

### r2（2026-12-16，依比爾貼上的 PR 17 審查意見）
- PR 8：歡迎訊息不在 PR 8 切換，改用 `config/app.v2Launched` 開關；`rich-menu.sh` 分 `test`／`launch` 兩種模式。
- PR 9：§0 加開 Share target picker；補 Cloud Storage bucket、公開網址、lifecycle、權限；webhook 記憶體調到 512Mi；儲存圖片改長按或外部瀏覽器；shareTargetPicker 不可用時的處理；快取鍵加版本前綴。
- PR 3：修 `saveSnapshot()` 整份覆寫會洗掉 `perf` 的問題；資料格式統一照 SPEC §2.1（`dist` 在 `perf[code]` 裡）；`history` 支援同日更正和承接 `navs/{date}`；逾時與批次寫入。
- PR 4：警語設定化要同時部署 scraper 和 webhook；補 `GET /api/config`、`POST /api/me/opened`、`/api/funds/:code` 的 history 與漲跌、`LINE_LOGIN_CHANNEL_ID`；路由分流簽章驗證；`/api/me*` 不快取；單檔查詢附撥回警語，多代號同樣附績效。
- PR 1：加兩個 Go／No-Go 檢查（純 HTTP 能否抓到、歷史列夠不夠回推基準日）；PR 2 補查不到基準日淨值時的顯示。
- PR 5：rewrites 順序、`liff.state`、`/focus` 佔位頁。PR 6：RR 延後顯示、同組代號切換器、所屬商品單選。
- PR 10：先實測 PDF；假日表缺年份時告警。PR 12：單檔文字查詢不加 LIFF 連結。PR 13：只做高於／低於；正式上線檢查清單獨立一節。
- §0：Endpoint URL 直接填預設網址；加 firebase-tools；加確認起始 8 檔。§1 標題和 §5 時程對齊，標註為樂觀估計。
- PR 8 的 Rich Menu PNG 在本機產出後 commit 進 repo。
- 比爾 12/16：帳戶基本資料有（註）時連同註和註下表格一起抓（PR 10、SPEC §2.7、§3.10）。
- 比爾 12/16 定案三點：月報只解析聚焦清單、PR 13 只做高於／低於、起始 8 檔沿用示意稿；SPEC §0.1、§3.10、§3.11 一併改。
- SPEC-v2 同步修正：§3.11.2 拿掉單檔文字查詢的 LIFF 連結；§3.12 歡迎訊息改用新版四格按鈕名稱、建立方式分 test／launch 兩種模式。
