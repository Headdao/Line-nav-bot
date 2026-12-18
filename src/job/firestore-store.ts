import { FieldValue, Firestore } from '@google-cloud/firestore';
import { resolveAppConfig } from '../core/app-config.js';
import type { DistHistory } from '../core/dists.js';
import { mergeHistory, type NavHistory } from '../core/history.js';
import { evaluateAlerts, mergeHits, type Alert, type AlertHit } from '../core/alerts.js';
import type { NavPoint } from '../core/types.js';
import type { RunState, Store } from './scrape-job.js';
import type { FundPerf } from '../core/perf.js';

/** 執行中的鎖超過這個時間視為失效（例如上一次執行中途當掉）。 */
const STALE_LOCK_MS = 10 * 60_000;

/**
 * 速報快照的寫法：這次有值的頂層欄位（funds、catalog 等）整欄取代，其他欄位（例如 v2 的 perf）保留，速報重跑不會洗掉。
 * 不用 merge: true，因為那會把 funds、catalog 逐鍵合併，已下架的標的就刪不掉。
 */
export function snapshotWrite(funds: Record<string, NavPoint>, meta: Record<string, unknown>) {
  const data: Record<string, unknown> = Object.fromEntries(Object.entries({ funds, ...meta }).filter(([, v]) => v !== undefined));
  return { data, mergeFields: Object.keys(data) };
}

/**
 * 逐人評估到價提醒，一個人失敗（transaction 衝突、暫時性錯誤）只記錄，繼續下一位；下次執行會再評估。
 * log 不印完整 userId。
 */
export async function evaluateEach(userIds: string[], one: (userId: string) => Promise<number>, warn: (m: string) => void = console.warn) {
  let total = 0;
  let failed = 0;
  for (const id of userIds) {
    try {
      total += await one(id);
    } catch (e) {
      failed++;
      warn(`到價提醒評估失敗（…${id.slice(-4)}）：${(e as Error).message}`);
    }
  }
  if (failed) warn(`到價提醒：${failed} 人評估失敗，下次執行會再評估`);
  return { total, failed };
}

export function firestoreStore(db = new Firestore({ ignoreUndefinedProperties: true })): Store {
  const snapshotRef = db.doc('snapshots/latest');
  // 整份寫入 {collection}/{code}，400 筆一個 batch
  const writeAll = async (collection: string, docs: Record<string, object>) => {
    let batch = db.batch();
    let n = 0;
    for (const [code, data] of Object.entries(docs)) {
      batch.set(db.doc(`${collection}/${code}`), { ...data, updatedAt: FieldValue.serverTimestamp() });
      if (++n % 400 === 0) {
        await batch.commit();
        batch = db.batch();
      }
    }
    if (n % 400) await batch.commit();
  };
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
        backfilled: s.get('backfilled'),
        trendAlerted: s.get('trendAlerted'),
      };
    },
    async saveSnapshot(funds, meta) {
      const { data, mergeFields } = snapshotWrite(funds, meta);
      await snapshotRef.set(data, { mergeFields });
    },
    async saveHistory(points) {
      const codes = Object.keys(points);
      if (!codes.length) return 0;
      const refs = codes.map((c) => db.doc(`history/${c}`));
      const docs = await db.getAll(...refs);
      let written = 0;
      let batch = db.batch();
      let inBatch = 0;
      for (const [i, doc] of docs.entries()) {
        const next = mergeHistory(doc.exists ? (doc.data() as NavHistory) : undefined, points[codes[i]]);
        if (!next) continue;
        batch.set(refs[i], { ...next, updatedAt: FieldValue.serverTimestamp() });
        written++;
        // Firestore 一個 batch 最多 500 筆
        if (++inBatch === 400) {
          await batch.commit();
          batch = db.batch();
          inBatch = 0;
        }
      }
      if (inBatch) await batch.commit();
      return written;
    },
    async addNotices(notices) {
      if (notices.length) await snapshotRef.set({ pendingNotices: FieldValue.arrayUnion(...notices) }, { mergeFields: ['pendingNotices'] });
    },
    async getPerf() {
      return ((await snapshotRef.get()).get('perf') as Record<string, FundPerf> | undefined) ?? {};
    },
    async savePerf(perf) {
      // 只寫 perf，funds、catalog 等其他欄位不動
      await snapshotRef.set({ perf }, { mergeFields: ['perf'] });
    },
    async getDists(codes) {
      if (!codes.length) return {};
      const docs = await db.getAll(...codes.map((c) => db.doc(`dists/${c}`)));
      return Object.fromEntries(docs.filter((d) => d.exists).map((d) => [d.id, d.data() as DistHistory]));
    },
    async saveDists(docs) {
      await writeAll('dists', docs);
    },
    async saveHistoryDocs(docs) {
      await writeAll('history', docs);
    },
    async markBackfilled(codes) {
      if (codes.length) await snapshotRef.set({ backfilled: FieldValue.arrayUnion(...codes) }, { mergeFields: ['backfilled'] });
    },
    async markTrendAlerted(codes, month) {
      // merge: true 只更新這些代號，trendAlerted 裡其他代號保留
      if (codes.length) await snapshotRef.set({ trendAlerted: Object.fromEntries(codes.map((c) => [c, month])) }, { merge: true });
    },
    async getHistories(codes) {
      if (!codes.length) return {};
      const docs = await db.getAll(...codes.map((c) => db.doc(`history/${c}`)));
      return Object.fromEntries(docs.filter((d) => d.exists).map((d) => [d.id, d.data() as NavHistory]));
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
    async markCrashNotified(date) {
      const ref = db.doc(`runs/${date}`);
      return db.runTransaction(async (tx) => {
        if ((await tx.get(ref)).get('crashNotified')) return false;
        tx.set(ref, { crashNotified: true }, { merge: true });
        return true;
      });
    },
    async saveRun(date, state) {
      await db.doc(`runs/${date}`).set(state);
    },
    async getAppConfig() {
      try {
        return resolveAppConfig((await db.doc('config/app').get()).data());
      } catch (e) {
        console.warn(`讀取 config/app 失敗，用預設警語：${(e as Error).message}`);
        return resolveAppConfig(undefined);
      }
    },
    async getUserSubs(userId) {
      const s = await db.doc(`users/${userId}`).get();
      const codes = (s.get('codes') as string[] | undefined) ?? [];
      const series = (s.get('series') as string[] | undefined) ?? [];
      const placement = (s.get('placement') as Record<string, string> | undefined) ?? {};
      const excluded = (s.get('excluded') as Record<string, string[]> | undefined) ?? {};
      return codes.length || series.length ? { codes, series, placement, excluded } : undefined;
    },
    async evaluateAlerts(navs) {
      // alerts 集合每人一份，不需要掃 users/
      const refs = await db.collection('alerts').listDocuments();
      // 每人一個 transaction：跟 LIFF 同時改設定時不會蓋掉對方
      const { total } = await evaluateEach(
        refs.map((r) => r.id),
        (userId) =>
          db.runTransaction(async (tx) => {
            const ref = db.doc(`alerts/${userId}`);
            const hitsRef = db.doc(`alertHits/${userId}`);
            const [a, h] = await Promise.all([tx.get(ref), tx.get(hitsRef)]);
            const r = evaluateAlerts((a.get('items') as Alert[] | undefined) ?? [], navs);
            if (!r.changed) return 0;
            tx.set(ref, { items: r.items }, { mergeFields: ['items'] });
            if (r.hits.length) tx.set(hitsRef, { hits: mergeHits((h.get('hits') as AlertHit[] | undefined) ?? [], r.hits) });
            return r.hits.length;
          }),
      );
      return total;
    },
  };
}
