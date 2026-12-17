/** labels/{account}.monthly 與 settings/focus 的讀寫（計畫 PR 11）。 */
import type { Firestore } from '@google-cloud/firestore';
import { DEFAULT_FOCUS, type StoredMonthly } from '../core/monthly.js';

export function firestoreMonthly(db: Firestore) {
  return {
    async getFocus(): Promise<string[]> {
      const codes = (await db.doc('settings/focus').get()).get('codes') as string[] | undefined;
      return codes?.length ? codes : DEFAULT_FOCUS;
    },
    async getFocusMeta(): Promise<{ reviewedMonth?: string; topN?: number; minCount?: number }> {
      const d = await db.doc('settings/focus').get();
      const topN = d.get('topN');
      const minCount = d.get('minCount');
      return {
        reviewedMonth: (d.get('reviewedMonth') as string | undefined) || undefined,
        ...(typeof topN === 'number' && topN > 0 ? { topN } : {}),
        ...(typeof minCount === 'number' && minCount >= 1 ? { minCount } : {}),
      };
    },
    async saveFocus(codes: string[], reviewedMonth: string) {
      await db.doc('settings/focus').set({ codes, reviewedMonth }, { mergeFields: ['codes', 'reviewedMonth'] });
    },
    async getAllSubs(): Promise<{ codes: string[]; series: string[] }[]> {
      const snap = await db.collection('users').select('codes', 'series').get();
      return snap.docs.map((d) => ({ codes: (d.get('codes') as string[] | undefined) ?? [], series: (d.get('series') as string[] | undefined) ?? [] }));
    },
    async saveFocusIndex(index: Record<string, { account: string; vol1y?: number; spice?: string }>) {
      await db.doc('snapshots/latest').set({ focusIndex: index }, { mergeFields: ['focusIndex'] });
    },
    /** labelOverrides/{帳戶}：比爾的標示覆寫（SPEC §3.11.3） */
    async getOverrides(accounts: string[]): Promise<Record<string, unknown>> {
      if (!accounts.length) return {};
      const docs = await db.getAll(...accounts.map((a) => db.doc(`labelOverrides/${a}`)));
      return Object.fromEntries(docs.filter((d) => d.exists).map((d) => [d.id, d.data()]));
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
