/**
 * 到價提醒的 Firestore 讀寫（計畫 PR 13、SPEC §2.5、§2.6）。
 * alerts/{userId}：{ items: Alert[] }；alertHits/{userId}：{ hits: AlertHit[] }。
 * 修改都用 transaction：每日評估（scraper job）和 LIFF 設定可能同時寫同一份。
 */
import type { Firestore } from '@google-cloud/firestore';
import type { AlertStore } from '../api/api.js';
import { removeHits, type Alert, type AlertHit } from '../core/alerts.js';

export function firestoreAlertStore(db: Firestore): AlertStore {
  const alertsRef = (u: string) => db.doc(`alerts/${u}`);
  const hitsRef = (u: string) => db.doc(`alertHits/${u}`);
  return {
    async get(userId) {
      return ((await alertsRef(userId).get()).get('items') as Alert[] | undefined) ?? [];
    },
    async update(userId, fn) {
      const ref = alertsRef(userId);
      return db.runTransaction(async (tx) => {
        const cur = ((await tx.get(ref)).get('items') as Alert[] | undefined) ?? [];
        const next = fn(cur);
        if (next !== cur) {
          // 刪光了就整份刪掉，每日評估不用再讀這個人
          if (next.length) tx.set(ref, { items: next, updatedAt: new Date().toISOString() });
          else tx.delete(ref);
        }
        return next;
      });
    },
    async getHits(userId) {
      return ((await hitsRef(userId).get()).get('hits') as AlertHit[] | undefined) ?? [];
    },
    async clearHits(userId, ids) {
      if (!ids.length) return;
      const ref = hitsRef(userId);
      await db.runTransaction(async (tx) => {
        const s = await tx.get(ref);
        if (!s.exists) return;
        const left = removeHits((s.get('hits') as AlertHit[] | undefined) ?? [], ids);
        if (left.length) tx.set(ref, { hits: left });
        else tx.delete(ref);
      });
    },
  };
}

/** 測試和本機用的記憶體版本。 */
export function memoryAlertStore(init: { alerts?: Record<string, Alert[]>; hits?: Record<string, AlertHit[]> } = {}) {
  const alerts: Record<string, Alert[]> = { ...init.alerts };
  const hits: Record<string, AlertHit[]> = { ...init.hits };
  const store: AlertStore = {
    get: async (u) => alerts[u] ?? [],
    update: async (u, fn) => (alerts[u] = fn(alerts[u] ?? [])),
    getHits: async (u) => hits[u] ?? [],
    clearHits: async (u, ids) => void (hits[u] = removeHits(hits[u] ?? [], ids)),
  };
  return { store, alerts, hits };
}
