# Line-nav-bot

法巴人壽 DMA 淨值 LINE 機器人。需求與開發計劃見 [PLAN.md](PLAN.md)。

## 目前進度

- `src/scraper/`：以一般 HTTP 請求抓官網保單頁與淨值頁（Big5 解碼，不需 Puppeteer）。
- `src/core/`：標的名稱解析、系列歸屬、撥回方式合併、純文字速報產生（含 5,000 字元分段）。
- `src/job/`：Cloud Run Job，交易日 12:15–13:30 抓取、存 Firestore、推播給管理者。
- `src/webhook/`：LINE webhook，處理「淨值」「訂閱」「我的標的」「連結」「說明」與加好友歡迎訊息。
- `src/config.ts`：保單清單（UA0054、UA0093、UA0078）、簡稱覆寫、7 檔精選。

## 部署

```bash
bash deploy/deploy-scraper.sh                       # 抓取工作 + 排程 + Firestore
ADMIN_USER_ID=Uxxxx bash deploy/deploy-webhook.sh   # LINE webhook，並讓抓取工作推播給管理者
```

## 本機實測

```bash
npm install
npm test                     # 單元測試
npm run scrape:once          # 實際抓官網，印出 7 檔精選速報
npm run scrape:once -- --all # 印出全部標的速報
```
