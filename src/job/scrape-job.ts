import { FEATURED_CODES, NAME_OVERRIDES, PRODUCTS, QUERY_URL } from '../config.js';
import { isTradingDay, taipeiNow, WINDOW_END, WINDOW_START } from '../core/calendar.js';
import { buildCatalog, buildSubscriptionLines, catalogToJSON, formatReport, type Subscription } from '../core/report.js';
import type { NavPoint, ProductPage } from '../core/types.js';
import type { LineClient } from '../line/client.js';

export interface RunState {
  status: 'running' | 'pending' | 'done' | 'failed';
  /** 當日第一次執行時，各標的在快照中的淨值日期；日期比它新才算「已更新」 */
  baseline?: Record<string, string>;
  attempts: number;
  pushed: boolean;
  lockedAt: number;
}

export interface Store {
  getSnapshot(): Promise<Record<string, NavPoint>>;
  saveSnapshot(funds: Record<string, NavPoint>, meta: Record<string, unknown>): Promise<void>;
  archive(date: string, funds: Record<string, NavPoint>): Promise<void>;
  /** 取得當日執行鎖；已完成或他人正在執行時回傳 null */
  lockRun(date: string, nowMs: number): Promise<RunState | null>;
  saveRun(date: string, state: RunState): Promise<void>;
  /** 使用者訂閱；沒有任何訂閱時回傳 undefined */
  getUserSubs(userId: string): Promise<Subscription | undefined>;
}

export interface JobDeps {
  store: Store;
  fetchProduct(code: string): Promise<ProductPage>;
  fetchNavs(codes: string[]): Promise<{ navs: Record<string, NavPoint>; failed: string[] }>;
  line?: LineClient;
  adminUserId?: string;
  now?: Date;
  /** 忽略交易日與時段檢查（手動實測用） */
  force?: boolean;
  /** 多少比例的標的淨值日期推進才算當日已更新 */
  updatedRatio?: number;
  monthlyPushLimit?: number;
  log?: (msg: string) => void;
}

export type JobResult =
  | { outcome: 'skipped'; reason: string }
  | { outcome: 'ran'; status: RunState['status']; advanced: number; total: number; failed: string[]; pushed: string | null };

export async function runScrapeJob(deps: JobDeps): Promise<JobResult> {
  const log = deps.log ?? console.log;
  const ratioNeeded = deps.updatedRatio ?? 0.8;
  const now = deps.now ?? new Date();
  const { date, minutes, weekday } = taipeiNow(now);

  if (!deps.force) {
    if (!isTradingDay(date, weekday)) return { outcome: 'skipped', reason: `${date} 非交易日` };
    if (minutes < WINDOW_START || minutes > WINDOW_END + 10) return { outcome: 'skipped', reason: '不在 12:15–13:30 抓取時段' };
  }

  // 手動實測不鎖、不記錄當日狀態，可重複執行
  const run = deps.force
    ? ({ status: 'running', attempts: 0, pushed: false, lockedAt: now.getTime() } as RunState)
    : await deps.store.lockRun(date, now.getTime());
  if (!run) return { outcome: 'skipped', reason: '今日已完成或另一個執行中' };

  const pages = await Promise.all(PRODUCTS.map((p) => deps.fetchProduct(p.code)));
  const catalog = buildCatalog(PRODUCTS, pages);
  const codes = [...catalog.funds.keys()];
  const snapshot = await deps.store.getSnapshot();

  run.baseline ??= Object.fromEntries(codes.map((c) => [c, snapshot[c]?.date ?? '']));
  const baseline = run.baseline;
  const isAdvanced = (c: string) => !!snapshot[c] && snapshot[c].date > (baseline[c] ?? '');

  const pending = codes.filter((c) => !isAdvanced(c));
  const { navs, failed } = await deps.fetchNavs(pending);
  for (const [c, p] of Object.entries(navs)) {
    if (!snapshot[c] || p.date >= snapshot[c].date) snapshot[c] = p;
  }
  run.attempts += 1;

  const advanced = codes.filter(isAdvanced).length;
  log(`[${date}] 第 ${run.attempts} 次：抓 ${pending.length} 檔，失敗 ${failed.length}，已更新 ${advanced}/${codes.length}`);

  let pushed: string | null = null;
  const isLast = deps.force ? false : minutes >= WINDOW_END;

  if (!run.pushed && advanced / codes.length >= ratioNeeded) {
    const sub = (deps.adminUserId && (await deps.store.getUserSubs(deps.adminUserId))) || { codes: FEATURED_CODES, series: [] };
    const opts = { nameOverrides: NAME_OVERRIDES, queryUrl: QUERY_URL };
    const texts = formatReport(buildSubscriptionLines(catalog, snapshot, sub, opts), opts);
    if (await sendToAdmin(deps, texts, log)) {
      run.pushed = true;
      pushed = 'report';
    }
  }

  if (advanced === codes.length) run.status = 'done';
  else if (isLast) {
    if (!run.pushed) {
      const msg = `⚠️法巴淨值 ${date} 抓取未完成\n已更新 ${advanced}/${codes.length} 檔，失敗 ${failed.length} 檔。\n好友查詢會先顯示最近一次成功的資料。`;
      if (await sendToAdmin(deps, [msg], log)) pushed = 'failure-notice';
    }
    run.status = run.pushed ? 'done' : 'failed';
  } else run.status = 'pending';

  await deps.store.saveSnapshot(snapshot, { updatedAt: now.toISOString(), products: pages.map((p) => p.code), catalog: catalogToJSON(catalog) });
  await deps.store.archive(date, Object.fromEntries(codes.filter((c) => snapshot[c]).map((c) => [c, snapshot[c]])));
  if (!deps.force) await deps.store.saveRun(date, run);

  return { outcome: 'ran', status: run.status, advanced, total: codes.length, failed, pushed };
}

/** 推播給比爾；檢查每月額度（Firestore 外再核對 LINE 官方用量）。 */
async function sendToAdmin(deps: JobDeps, texts: string[], log: (m: string) => void): Promise<boolean> {
  if (!deps.line || !deps.adminUserId) {
    log('未設定 LINE token 或管理者 User ID，略過推播。內容：\n' + texts.join('\n---\n'));
    return false;
  }
  const limit = deps.monthlyPushLimit ?? 200;
  const [used, quota] = await Promise.all([deps.line.quotaConsumption(), deps.line.quota()]);
  if (used >= Math.min(limit, quota ?? Infinity)) {
    log(`本月推播已用 ${used} 則，達上限，不推播。`);
    return false;
  }
  await deps.line.push(deps.adminUserId, texts);
  return true;
}
