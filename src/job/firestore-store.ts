import { Firestore } from '@google-cloud/firestore';
import type { NavPoint } from '../core/types.js';
import type { RunState, Store } from './scrape-job.js';

/** 執行中的鎖超過這個時間視為失效（例如上一次執行中途當掉）。 */
const STALE_LOCK_MS = 10 * 60_000;

export function firestoreStore(db = new Firestore({ ignoreUndefinedProperties: true })): Store {
  const snapshotRef = db.doc('snapshots/latest');
  return {
    async getSnapshot() {
      const s = await snapshotRef.get();
      return (s.get('funds') as Record<string, NavPoint> | undefined) ?? {};
    },
    async getMeta() {
      const s = await snapshotRef.get();
      return {
        catalog: s.get('catalog'),
        pendingNotices: s.get('pendingNotices'),
        reportedUnlisted: s.get('reportedUnlisted'),
        lastScanDate: s.get('lastScanDate'),
        autoProducts: s.get('autoProducts'),
        reportedSkipped: s.get('reportedSkipped'),
      };
    },
    async saveSnapshot(funds, meta) {
      await snapshotRef.set({ funds, ...meta });
    },
    async archive(date, funds) {
      await db.doc(`navs/${date}`).set({ funds });
    },
    async lockRun(date, nowMs) {
      const ref = db.doc(`runs/${date}`);
      return db.runTransaction(async (tx) => {
        const cur = (await tx.get(ref)).data() as RunState | undefined;
        if (cur && (cur.status === 'done' || cur.status === 'failed')) return null;
        if (cur?.status === 'running' && nowMs - cur.lockedAt < STALE_LOCK_MS) return null;
        const next: RunState = { attempts: 0, pushed: false, ...cur, status: 'running', lockedAt: nowMs };
        tx.set(ref, next);
        return next;
      });
    },
    async saveRun(date, state) {
      await db.doc(`runs/${date}`).set(state);
    },
    async getUserSubs(userId) {
      const s = await db.doc(`users/${userId}`).get();
      const codes = (s.get('codes') as string[] | undefined) ?? [];
      const series = (s.get('series') as string[] | undefined) ?? [];
      const placement = (s.get('placement') as Record<string, string> | undefined) ?? {};
      return codes.length || series.length ? { codes, series, placement } : undefined;
    },
  };
}
