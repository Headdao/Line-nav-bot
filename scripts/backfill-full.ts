/**
 * 回補全部追蹤代號成立以來的淨值與撥回（績效走勢，SPEC-v2 §3.14.1、計劃 PR T1）。
 * 每次請求間隔 3 秒（moneydj 連續請求會回 404），一檔兩個請求，約 130 檔要 15 分鐘左右。
 * 可重跑：已有的日期照官網這次讀到的值，撥回沒變不寫。
 *
 * 用法（比爾的 Mac，已 gcloud auth application-default login）：
 *   GOOGLE_CLOUD_PROJECT=line-nav-bot npm run backfill:full                       # 只抓、只列出，不寫入
 *   GOOGLE_CLOUD_PROJECT=line-nav-bot npm run backfill:full -- --write            # 實際寫入
 *   GOOGLE_CLOUD_PROJECT=line-nav-bot npm run backfill:full -- --codes DMA112,DMA113 --write
 *   GOOGLE_CLOUD_PROJECT=line-nav-bot npm run backfill:full -- --all --write   # 連已回補過的也重抓
 * 沒帶 --codes 時略過 snapshots/latest.backfilled 裡已回補的代號；每檔寫完就記下，中斷後重跑會從沒寫到的接著補。
 */
import { Firestore } from '@google-cloud/firestore';
import { taipeiNow } from '../src/core/calendar.js';
import { catalogFromJSON } from '../src/core/report.js';
import { backfillCodes } from '../src/job/backfill.js';
import { firestoreStore } from '../src/job/firestore-store.js';
import { fetchDistPage, fetchNavRange } from '../src/scraper/fetch.js';

const args = process.argv.slice(2);
const write = args.includes('--write');
const codesArg = args.includes('--codes') ? args[args.indexOf('--codes') + 1] : undefined;
if (args.includes('--codes') && (!codesArg || codesArg.startsWith('--'))) {
  console.error('--codes 後面要接代號，例如 --codes DMA112,DMA113');
  process.exit(1);
}
const projectId = process.env.GOOGLE_CLOUD_PROJECT;
if (!projectId) {
  console.error('請先設定 GOOGLE_CLOUD_PROJECT（例如 GOOGLE_CLOUD_PROJECT=line-nav-bot），避免寫到別的專案。');
  process.exit(1);
}
const db = new Firestore({ projectId, ignoreUndefinedProperties: true });
const store = firestoreStore(db);
const meta = await store.getMeta();
const all = meta.catalog ? [...catalogFromJSON(meta.catalog).funds.keys()].sort() : [];
const done = new Set(args.includes('--all') ? [] : (meta.backfilled ?? []));
const codes = codesArg ? codesArg.toUpperCase().split(',').map((c) => c.trim()).filter(Boolean) : all.filter((c) => !done.has(c));
if (!codesArg && all.length && !codes.length) {
  console.log(`全部 ${all.length} 檔都回補過了；要重抓請加 --all`);
  process.exit(0);
}
if (!codes.length) {
  console.error('找不到代號：snapshots/latest 還沒有 catalog，或 --codes 是空的。');
  process.exit(1);
}
const to = taipeiNow().date.replace(/-/g, '/');
console.log(`目標專案：${projectId}，${codes.length} 檔${done.size && !codesArg ? `（略過已回補的 ${all.length - codes.length} 檔）` : ''}，迄日 ${to}${write ? '（會寫入）' : '（只列出，不寫入）'}；預估 ${Math.ceil((codes.length * 2 * 3) / 60)} 分鐘`);

const r = await backfillCodes(
  {
    fetchNavRange,
    fetchDistPage,
    getHistories: store.getHistories,
    getDists: store.getDists,
    saveHistoryDocs: store.saveHistoryDocs,
    saveDists: store.saveDists,
    onDone: (c) => store.markBackfilled([c]),
  },
  codes,
  { to, write },
);
console.log(`\n完成 ${r.done.length} 檔，失敗 ${r.failed.length} 檔${r.failed.length ? `：${r.failed.map((f) => f.code).join(',')}` : ''}`);
const noDist = r.done.filter((x) => x.dists === null).map((x) => x.code);
if (noDist.length) console.log(`撥回公告讀不到（淨值已補好，走勢先借同組淨值相同代號的撥回，每日排程讀到後自動補上）：${noDist.join(',')}`);
if (r.failed.length) console.log(`失敗的可以再跑一次：GOOGLE_CLOUD_PROJECT=${projectId} npm run backfill:full -- --codes ${r.failed.map((f) => f.code).join(',')}${write ? ' --write' : ''}`);
if (!write) console.log('確認後加 --write 實際寫入');
