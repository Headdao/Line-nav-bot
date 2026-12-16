/**
 * 一次性承接：把 v1 每日存的 navs/{date} 匯入 history/{code}（SPEC §2.3）。
 * 重跑不會重複寫（同日期同淨值會略過），可以放心多跑。
 *
 * 用法（比爾的 Mac，已 gcloud auth application-default login）：
 *   GOOGLE_CLOUD_PROJECT=line-nav-bot npx tsx scripts/backfill-history.ts          # 先看會寫什麼，不寫入
 *   GOOGLE_CLOUD_PROJECT=line-nav-bot npx tsx scripts/backfill-history.ts --write  # 實際寫入
 */
import { FieldValue, Firestore } from '@google-cloud/firestore';
import { mergeHistoryAll, type NavHistory } from '../src/core/history.js';
import type { NavPoint } from '../src/core/types.js';

const write = process.argv.includes('--write');
const db = new Firestore({ ignoreUndefinedProperties: true });

const days = await db.collection('navs').get();
const byCode = new Map<string, NavPoint[]>();
for (const day of days.docs) {
  const funds = (day.get('funds') as Record<string, NavPoint> | undefined) ?? {};
  for (const [code, p] of Object.entries(funds)) {
    if (!byCode.has(code)) byCode.set(code, []);
    byCode.get(code)!.push(p);
  }
}
console.log(`navs 共 ${days.size} 天、${byCode.size} 檔`);

const codes = [...byCode.keys()].sort();
const refs = codes.map((c) => db.doc(`history/${c}`));
const docs = codes.length ? await db.getAll(...refs) : [];
let batch = db.batch();
let inBatch = 0;
let changed = 0;
for (const [i, doc] of docs.entries()) {
  const before = doc.exists ? (doc.data() as NavHistory) : undefined;
  const next = mergeHistoryAll(before, byCode.get(codes[i])!);
  if (!next) continue;
  changed++;
  console.log(`${codes[i]}：${before?.dates.length ?? 0} → ${next.dates.length} 筆（${next.dates[0]} ～ ${next.dates.at(-1)}）`);
  if (!write) continue;
  batch.set(refs[i], { ...next, updatedAt: FieldValue.serverTimestamp() });
  if (++inBatch === 400) {
    await batch.commit();
    batch = db.batch();
    inBatch = 0;
  }
}
if (write && inBatch) await batch.commit();
console.log(write ? `已寫入 ${changed} 檔` : `會更新 ${changed} 檔；確認後加 --write 實際寫入`);
