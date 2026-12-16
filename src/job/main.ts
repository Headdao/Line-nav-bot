/**
 * Cloud Run Job 進入點。由 Cloud Scheduler 於交易日 12:00–13:45 每 15 分鐘觸發，
 * 程式內只在 12:15–13:30 實際執行。
 *
 * 環境變數：
 *   LINE_CHANNEL_ACCESS_TOKEN  （Secret Manager）未設定時只抓資料不推播
 *   ADMIN_USER_ID              比爾的 LINE User ID
 *   FORCE=1                    忽略交易日與時段（手動實測）
 *   SCAN=1                     這次一定做全站掃描並比對官網商品清單（自動加入新商品）
 *   PERF=1                     不等速報、這次一定抓績效與撥回（手動實測；搭配 FORCE=1）
 *   PROFILES=1                 不等速報、這次一定重掃全部投資帳戶介紹 PDF（手動實測；搭配 FORCE=1）
 */
import { lineClient } from '../line/client.js';
import { Firestore } from '@google-cloud/firestore';
import { fetchBasic, fetchNavs, fetchPdf, fetchPerfDist, fetchProduct, fetchProductList, parseProfilePdf, perfUrl } from '../scraper/fetch.js';
import { firestoreProfiles } from './profile-store.js';
import { firestoreStore } from './firestore-store.js';
import { runScrapeJob } from './scrape-job.js';

const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
const db = new Firestore({ ignoreUndefinedProperties: true });
const profiles = firestoreProfiles(db);
const result = await runScrapeJob({
  store: firestoreStore(db),
  fetchProduct,
  fetchProductList,
  fetchNavs: (codes) => fetchNavs(codes),
  line: token ? lineClient(token) : undefined,
  adminUserId: process.env.ADMIN_USER_ID,
  force: process.env.FORCE === '1',
  scanNow: process.env.SCAN === '1',
  fetchPerfDist,
  perfSourceUrl: perfUrl,
  perfNow: process.env.PERF === '1',
  profiles: {
    fetchBasic,
    fetchPdf,
    parsePdf: parseProfilePdf,
    getProfiles: profiles.getProfiles,
    saveProfiles: profiles.saveProfiles,
    getBlockedMonth: profiles.getBlockedMonth,
    setBlockedMonth: profiles.setBlockedMonth,
  },
  profilesNow: process.env.PROFILES === '1',
});
console.log(JSON.stringify(result));
