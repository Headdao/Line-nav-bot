/** labels/{account}.monthly 與 settings/focus 的讀寫（計畫 PR 11）。 */
import type { Firestore } from '@google-cloud/firestore';
import { DEFAULT_FOCUS, type StoredMonthly } from '../core/monthly.js';

export function firestoreMonthly(db: Firestore) {
  return {
    async getFocus(): Promise<string[]> {
      const codes = (await db.doc('settings/focus').get()).get('codes') as string[] | undefined;
      return codes?.length ? codes : DEFAULT_FOCUS;
    },
    async getMonthly(accounts: string[]): Promise<Record<string, StoredMonthly>> {
      if (!accounts.length) return {};
      const docs = await db.getAll(...accounts.map((a) => db.doc(`labels/${a}`)));
      const out: Record<string, StoredMonthly> = {};
      for (const d of docs) {
        const r = d.exists ? (d.get('monthly') as StoredMonthly | undefined) : undefined;
        if (r) out[d.id] = r;
      }
      return out;
    },
    async saveMonthly(items: Record<string, StoredMonthly>) {
      const batch = db.batch();
      // 只寫 monthly 欄位；PR 12 的標示欄位與比爾的覆寫不動
      for (const [a, m] of Object.entries(items)) batch.set(db.doc(`labels/${a}`), { monthly: JSON.parse(JSON.stringify(m)) }, { mergeFields: ['monthly'] });
      await batch.commit();
    },
  };
}
