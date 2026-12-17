/**
 * 一次性的設定修正，在比爾的 Mac 上跑（第一次要 gcloud auth application-default login）。
 *
 *   GOOGLE_CLOUD_PROJECT=line-nav-bot npm run admin -- disclaimers   # config/app.disclaimers 寫成程式內的統一警語
 *   GOOGLE_CLOUD_PROJECT=line-nav-bot npm run admin -- focus-reset   # settings/focus.codes 還原成起始 8 檔
 *
 * 不加 --write 只印出會改成什麼，加了才寫入。
 */
import { Firestore } from '@google-cloud/firestore';
import { DEFAULT_APP_CONFIG } from '../src/core/app-config.js';
import { DEFAULT_FOCUS } from '../src/core/monthly.js';

const projectId = process.env.GOOGLE_CLOUD_PROJECT;
if (!projectId) {
  console.error('請先設定 GOOGLE_CLOUD_PROJECT（例如 GOOGLE_CLOUD_PROJECT=line-nav-bot），避免寫到別的專案。');
  process.exit(1);
}
const cmd = process.argv.slice(2).find((a) => !a.startsWith('--'));
const write = process.argv.includes('--write');
const db = new Firestore({ projectId });

if (cmd === 'disclaimers') {
  const ref = db.doc('config/app');
  const before = (await ref.get()).get('disclaimers');
  console.log('目前：', JSON.stringify(before ?? '（沒有設定，用程式預設）', null, 2));
  console.log('改成：', JSON.stringify(DEFAULT_APP_CONFIG.disclaimers, null, 2));
  if (write) await ref.set({ disclaimers: DEFAULT_APP_CONFIG.disclaimers }, { mergeFields: ['disclaimers'] });
} else if (cmd === 'focus-reset') {
  const ref = db.doc('settings/focus');
  const before = ((await ref.get()).get('codes') as string[] | undefined) ?? [];
  console.log(`目前 ${before.length} 檔：${before.join('、') || '（沒有設定，用起始 8 檔）'}`);
  console.log(`改成 ${DEFAULT_FOCUS.length} 檔：${DEFAULT_FOCUS.join('、')}`);
  const removed = before.filter((c) => !DEFAULT_FOCUS.includes(c));
  if (removed.length) console.log(`會拿掉：${removed.join('、')}`);
  // 文字單檔查詢的辣度讀 snapshots/latest.focusIndex，拿掉的帳戶也要清掉，不必等下次月報
  const latest = db.doc('snapshots/latest');
  const index = ((await latest.get()).get('focusIndex') ?? {}) as Record<string, { account: string }>;
  const keep = Object.fromEntries(Object.entries(index).filter(([, v]) => DEFAULT_FOCUS.includes(v.account)));
  const dropped = Object.keys(index).filter((c) => !(c in keep));
  if (dropped.length) console.log(`辣度索引會拿掉：${dropped.join('、')}`);
  if (write) {
    await ref.set({ codes: DEFAULT_FOCUS }, { mergeFields: ['codes'] });
    await latest.set({ focusIndex: keep }, { mergeFields: ['focusIndex'] });
  }
} else {
  console.error('用法：npm run admin -- disclaimers|focus-reset [--write]');
  process.exit(1);
}
console.log(write ? '已寫入。' : '這次只是預覽，確認沒問題再加 --write。');
