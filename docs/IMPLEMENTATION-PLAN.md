# v2 實作計劃（待比爾 review）

最後更新：2026-12-16
依據：`docs/SPEC-v2.md`（r9）、`docs/LIFF-DESIGN.md`、LIFF 頁面示意 https://claude.ai/artifact/B9axZsBadVCdAR1zAJE3KD

> 比爾核准這份計劃之前，不寫 v2 程式。

---

## 0. 開工前比爾要先做的事

1. **建 LINE Login Channel**：要建在 Bot 的 Messaging API Channel 同一個 Provider 底下（§1.1）。
2. **在 LINE Login Channel 底下建 LIFF App**：
   - size 選 `Full`
   - scope 勾 `openid`、`profile`
   - Endpoint URL 先填 Firebase Hosting 的預設網址，等 PR 5 部署後再改
   - 建好後把 LIFF ID 和 Login Channel ID 給我
3. **開啟 Firebase Hosting**：在 `line-nav-bot` 專案開啟即可。
4. **提供警語條文**：從 `/Users/apple/compliance/outputs` 的檢核表挑出要用的條文，貼給我或放進 repo。對外文字一律不寫「個人整理」「非官方」。
5. **在 Mac 上跑實測腳本**：這個 container 連不到 cardif.moneydj.com 和 life.cardif.com.tw，所以實測要在你的 Mac 上跑。PR 1 會附腳本，跑完把 fixture 檔 commit 上來即可。

---

## 1. 第一階段：查詢體驗（約 2 週）

每個 PR 都有單元測試，合併前由比爾 code review。順序依照相依關係排。

### PR 1：實測腳本與 fixture
- `scripts/fetch-fixtures.ts`：抓 2 到 3 檔 DMA 的以下頁面，存到 `test/fixtures/`：
  - 帳戶頁
  - 基金績效頁（含撥回、不含撥回）
  - 撥回紀錄頁
- 比爾在 Mac 上執行一次，回報結果。
- 我依 fixture 確認以下幾點，寫回 SPEC §3.1 的「實測結果」：
  - 編碼
  - 表格結構
  - 含撥回和不含撥回在頁面上怎麼呈現
  - 撥回金額和基準日從哪裡取得
- 不改線上行為。

### PR 2：績效與撥回解析（純函式）
- `src/scraper/perf.ts`：解析全部期間的績效，含撥回、不含撥回各一組；依表頭文字定位欄位。
- `src/scraper/dist.ts`：解析當次撥回金額和基準日。
- `src/core/dist.ts`：撥回率 = 撥回金額 ÷ 基準日淨值。
- 測試全部用 PR 1 的 fixture。
- 不改線上行為。

### PR 3：每日淨值保留與績效寫入（Job）
- `history/{code}`：淨值日期往前推進時追加一筆，永不刪除。
- 速報送出後，執行績效和撥回抓取，寫入 `snapshots/latest.perf` 和 `.dist`。
  - 用 `runs/{date}.perfDone` 控制一天只抓一次。
  - 單檔失敗時沿用前一次的資料；全部失敗時，在隔天速報最後加一行提示。
- 部署：比爾在 Mac 上跑 `deploy/deploy-scraper.sh`。

### PR 4：警語設定化與 API
- `config/app.disclaimers`：存放 PR 前比爾提供的條文。v1 速報頁尾和 LIFF 頁尾都改從這裡讀。
- `src/api`，跟 webhook 同一個 Cloud Run 服務：
  - ID token 驗證（向 LINE verify，結果快取到 token 的 exp）
  - `GET /api/funds`、`GET /api/funds/:code`
  - `GET /api/me`、`PUT /api/me/subs`：整批取代 codes、series、placement，跟文字指令共用同一個寫入函式
- 單檔文字查詢（例如「DMA100」）加上 3 個期間的含撥回績效和當次撥回率。
- 部署：比爾跑 `deploy/deploy-webhook.sh`。

### PR 5：LIFF 前端骨架與「我的標的」
- `liff/`：Vite + React + TypeScript，部署到 Firebase Hosting，用 `rewrites` 把 `/api/**` 轉到 Cloud Run。
- 設計 token 照 LIFF-DESIGN.md：色碼、字級、圓角、線條圖示。
- 這個 PR 做的頁面：
  - `/` 我的標的，依商品分組
  - 我的標的的編輯模式：移除單檔、取消整個商品
  - `/help` 使用說明
- 切換頁面時同步更新網址，讓 Android 的返回鍵回到上一頁。
- 部署：比爾跑新的 `deploy/deploy-liff.sh`。

### PR 6：單檔頁
- `/fund/:code`：
  - 開場區：當日淨值完整顯示
  - 當次撥回卡：完整顯示，含下一次基準日；PR 10 之前先顯示「—」
  - 摘要卡：績效、淨值紀錄
  - 子頁：`/fund/:code/perf`、`/fund/:code/nav`
  - 「所屬商品與提醒」卡：第一階段只放所屬商品和取消訂閱，提醒列等第二階段再出現
- 官網淨值頁按鈕。

### PR 7：搜尋訂閱
- `/search`：
  - 用名稱、代號、投信搜尋，每列有訂閱按鈕
  - 「依商品訂閱」：每個商品可整批訂閱
- 合併列示的同組代號，訂閱一次就是整組，跟文字指令的行為一致。

### PR 8：Rich Menu 與歡迎訊息
- `assets/rich-menu/`：
  - 四格圖片，2500×843，由 HTML 輸出 PNG
  - `rich-menu.json`
- `deploy/rich-menu.sh`：建立選單、上傳圖片、設為預設選單、刪除舊的 API 選單。
- 加好友的歡迎訊息改成引導使用選單。
- `stats` 加記 LIFF 開啟次數，「統計」回覆多一行。
- 這個 PR 只把選單綁給比爾一人測試；正式設為預設選單、停用 v1 選單，等 PR 13 到價提醒也完成、全部驗收後一起做（見第 4 節第 1、3 點）。

### PR 9：分享圖卡（比爾 12/16 決定提前）
- `src/cardgen/`：用 satori + @resvg/resvg-js 在同一個 Cloud Run 服務產生 1080×1350 PNG，快取存 Cloud Storage，30 天自動刪除。
- 圖卡內容照示意稿：帳戶名、淨值和日期、當次撥回率、下一次基準日、一年報酬（含／不含撥回）；底部只印一行資料來源。
- LIFF `/fund/:code/share`：預覽、兩個開關（當次撥回、一年報酬）、警語訊息預覽。
- 「傳給 LINE 好友」：shareTargetPicker 一次送出兩則，第一則圖卡、第二則公版警語（不能關閉）。
- 「儲存圖片」旁邊放「複製警語」。
- 下一次基準日在 PR 10 之前先不顯示。

**第一階段驗收**（SPEC §5）：
- 比爾從（只綁給他的）Rich Menu 開 LIFF，完成搜尋和訂閱，包括整組和整個商品；文字指令「我的標的」看得到同樣的結果。
- 聊天室的所有回覆都不含 LIFF 連結。
- 抽 5 檔，單檔頁的績效跟官網逐欄比對，數字一致。
- 警語逐條對照檢核表。

---

## 2. 第一階段後：月報、配息基準日、聚焦標的（約 1 到 1.5 週）

### PR 10：投資帳戶介紹 PDF 與配息基準日
- 每檔掃一次 PDF，取出配息基準日規則和基本資料，存進 `profiles/{code}`。
- 用台灣交易日曆推算下一個基準日，跨年和假日都要算對。
- 每月比對 PDF 的 hash，有變動才重掃（撥回率每年 10 月可能調整）。

### PR 11：帳戶月報解析
- 每月 15 日以後檢查並解析月報 PDF，結果存進 `labels/{account}`。
- 先實測月報的網址規則和格式，存 2 到 3 份 fixture，不同投信各一份；實測一樣要在比爾的 Mac 上跑。
- 月報有差異時，附在比爾的每日推播裡。

### PR 12：聚焦標的
- 聚焦清單存在 `settings/focus.codes`，先放比爾指定的 8 檔。
- 每月跟月報解析一起跑：訂閱人數前 8 名、但還不在清單裡的帳戶，自動補進清單，舊的不刪。
- 標示規則表：特色徽章、辣度、保存方式、過敏原；比爾可以用 `labelOverrides` 覆寫。
- LIFF 頁面：
  - `/focus` 頁，含卡片和篩選
  - 單檔頁的類全委標示摘要卡和子頁，帳戶基本資料收在標示裡
  - 不在聚焦清單的帳戶，單檔頁把帳戶基本資料顯示成一般卡片

---

## 3. 第二階段與之後

- **PR 13，到價提醒（上線前最後一個）**：`alerts`、每日評估、跨回門檻另一側才重新啟用、單檔頁提醒設定、我的標的頁頂的提醒卡。
  - 完成並經比爾全部驗收後，**正式上線**：四格選單設為所有人的預設選單、停用 v1 選單、改歡迎訊息。
- **之後視需求**：比較排行、付費推播、其他保險公司的 adapter。

---

## 4. 需要比爾決定

1. **Rich Menu 上線時機（比爾 12/16 定案：全部準備好再一起上）**
   - PR 8 先做好四格選單，但**只綁定比爾一人**（LINE 可以把選單綁給指定使用者），讓比爾在正式上線前先測完整流程。
   - 其他好友在這段期間照舊使用 v1 的選單和文字指令，看不到 LIFF。
   - PR 13 到價提醒完成、比爾全部驗收過後，才把四格選單設為所有人的預設選單，LIFF 一次全部上線。
2. **分享圖卡提前（比爾 12/16 定案）**：移到第一階段，排在 PR 9。
3. **到價提醒（比爾 12/16 定案）**：功能完整後再一起上線。PR 13 照順序做，但跟其他 PR 一樣只對比爾開放測試；正式上線時間點改為 PR 13 完成之後。原本「v1 統計跑滿 4 週再決定是否做提醒」的進入條件不再適用。
4. **LIFF 網域**：用 Firebase 預設網址就夠用，因為 LIFF 只從選單開，使用者看不到網址。要用自己的網域，可以另外開一個子網域（例如 app.headdao.tw），跟短網址 n.headdao.tw 分開。建議先用預設網址。
5. **前端框架（比爾 12/16 定案）**：Vite + React + TypeScript。

---

## 5. 時程估計（推測）

| 階段 | PR | 估計 |
|---|---|---|
| 第一階段 | 1 到 9 | 約 2.5 週，含等實測和部署的時間 |
| 第一階段後 | 10 到 12 | 約 1 到 1.5 週 |
| 第二階段 | 13 | 約 3 到 5 天 |

每個 PR 部署都是比爾在 Mac 上執行腳本；我在 PR 說明裡寫清楚要跑的指令。
