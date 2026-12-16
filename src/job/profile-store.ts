/**
 * profiles/{code} 的讀寫（計畫 PR 10）。Job 每月寫入；webhook 讀單檔頁用的完整資料、寫比爾手動補的規則。
 * 速報快照另存 profileIndex（規則、RR），webhook 回覆文字查詢時不必多讀。
 */
import type { Firestore } from '@google-cloud/firestore';
import { fromStored, toStored, type FundProfile } from '../core/profile.js';
import type { DistRuleKind } from '../core/dist-rule.js';
import type { ProfileIndexEntry } from './profiles.js';

export function firestoreProfiles(db: Firestore) {
  const snapshotRef = db.doc('snapshots/latest');
  return {
    async getProfiles(codes: string[]): Promise<Record<string, FundProfile>> {
      if (!codes.length) return {};
      const docs = await db.getAll(...codes.map((c) => db.doc(`profiles/${c}`)));
      const out: Record<string, FundProfile> = {};
      for (const d of docs) {
        const p = d.exists ? fromStored(d.data()) : undefined;
        if (p) out[d.id] = p;
      }
      return out;
    },
    async getProfile(code: string): Promise<FundProfile | undefined> {
      const d = await db.doc(`profiles/${code}`).get();
      return d.exists ? fromStored(d.data()) : undefined;
    },
    async saveProfiles(profiles: Record<string, FundProfile>, index: Record<string, ProfileIndexEntry>) {
      const entries = Object.entries(profiles);
      for (let i = 0; i < entries.length; i += 400) {
        const batch = db.batch();
        for (const [c, p] of entries.slice(i, i + 400)) batch.set(db.doc(`profiles/${c}`), toStored(p));
        await batch.commit();
      }
      // 只寫 profileIndex，速報快照的其他欄位不動
      await snapshotRef.set({ profileIndex: index }, { mergeFields: ['profileIndex'] });
    },
    async getBlockedMonth(): Promise<string | undefined> {
      return ((await snapshotRef.get()).get('profilesBlockedMonth') as string | undefined) || undefined;
    },
    async setBlockedMonth(month: string) {
      await snapshotRef.set({ profilesBlockedMonth: month }, { mergeFields: ['profilesBlockedMonth'] });
    },
    /** 「基準日 DMA118 每月第一個資產評價日」：手動補規則，之後重掃 PDF 不覆寫（SPEC §3.10） */
    async setManualRule(codes: string[], rule: string, kind: DistRuleKind) {
      const batch = db.batch();
      for (const c of codes) {
        // 不寫 checkedAt：還沒掃過 PDF 的代號，明天的排程照樣會去抓欄位與註
        batch.set(db.doc(`profiles/${c}`), { distRule: rule, distRuleKind: kind, manual: true }, { mergeFields: ['distRule', 'distRuleKind', 'manual'] });
      }
      await batch.commit();
      const update = Object.fromEntries(codes.flatMap((c) => [[`profileIndex.${c}.rule`, rule], [`profileIndex.${c}.kind`, kind]]));
      await snapshotRef.update(update);
    },
  };
}
