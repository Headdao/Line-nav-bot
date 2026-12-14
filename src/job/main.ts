/**
 * Cloud Run Job 進入點。由 Cloud Scheduler 於交易日 12:00–13:45 每 15 分鐘觸發，
 * 程式內只在 12:15–13:30 實際執行。
 *
 * 環境變數：
 *   LINE_CHANNEL_ACCESS_TOKEN  （Secret Manager）未設定時只抓資料不推播
 *   ADMIN_USER_ID              比爾的 LINE User ID
 *   FORCE=1                    忽略交易日與時段（手動實測）
 */
import { lineClient } from '../line/client.js';
import { fetchNavs, fetchProduct } from '../scraper/fetch.js';
import { firestoreStore } from './firestore-store.js';
import { runScrapeJob } from './scrape-job.js';

const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
const result = await runScrapeJob({
  store: firestoreStore(),
  fetchProduct,
  fetchNavs: (codes) => fetchNavs(codes),
  line: token ? lineClient(token) : undefined,
  adminUserId: process.env.ADMIN_USER_ID,
  force: process.env.FORCE === '1',
});
console.log(JSON.stringify(result));
