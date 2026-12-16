/**
 * 在比爾的 Mac 上抓投資帳戶介紹 PDF、寫回 Firestore（計畫 PR 10 補充）。
 * 官網 life.cardif.com.tw 擋 Google Cloud 機房的下載（HTTP 403），家裡／辦公室網路可以正常下載。
 * 解析與寫入跟排程完全同一套（src/job/profiles.ts），寫完 webhook 一分鐘內就看得到。
 *
 * 用法（Mac，Line-nav-bot-repo 目錄，先 npm ci；第一次要 gcloud auth application-default login）：
 *   GOOGLE_CLOUD_PROJECT=line-nav-bot npm run profiles:local          # 本月還沒成功的才抓
 *   GOOGLE_CLOUD_PROJECT=line-nav-bot npm run profiles:local -- --all # 全部重抓
 */
import { Firestore } from '@google-cloud/firestore';
import { catalogFromJSON } from '../src/core/report.js';
import { taipeiNow } from '../src/core/calendar.js';
import { firestoreProfiles } from '../src/job/profile-store.js';
import { updateProfiles } from '../src/job/profiles.js';
import { fetchBasic, fetchPdf, parseProfilePdf } from '../src/scraper/fetch.js';

const projectId = process.env.GOOGLE_CLOUD_PROJECT;
if (!projectId) {
  console.error('請先設定 GOOGLE_CLOUD_PROJECT（例如 GOOGLE_CLOUD_PROJECT=line-nav-bot），避免寫到別的專案。');
  process.exit(1);
}
const all = process.argv.includes('--all');
const db = new Firestore({ projectId, ignoreUndefinedProperties: true });
const snap = await db.doc('snapshots/latest').get();
if (!snap.exists || !snap.get('catalog')) {
  console.error('snapshots/latest 沒有標的清單，請先讓排程跑過一次速報。');
  process.exit(1);
}
const catalog = catalogFromJSON(snap.get('catalog'));
const profiles = firestoreProfiles(db);
const date = taipeiNow().date;
console.log(`目標專案：${projectId}，${catalog.funds.size} 檔，${all ? '全部重抓' : '只抓本月還沒成功的'}`);

const r = await updateProfiles(
  { fetchBasic, fetchPdf, parsePdf: parseProfilePdf, getProfiles: profiles.getProfiles, saveProfiles: profiles.saveProfiles, concurrency: 2 },
  catalog,
  date,
  { force: all },
);
for (const n of r.notices) console.log(n);
if (r.failed.length) console.log(`沒抓到：${r.failed.join(', ')}`);
// 全部成功才清掉「本月被擋」的記號；還有沒抓到的就留著，排程照樣不重試
if (!r.failed.length) await db.doc('snapshots/latest').set({ profilesBlockedMonth: '' }, { mergeFields: ['profilesBlockedMonth'] });
console.log(`完成：讀到 ${r.updated} 檔。LINE 傳「DMA112」應該會多一行「📅 下一次撥回基準日」。`);
