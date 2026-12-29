import { FEATURED_CODES, NAME_OVERRIDES, PRODUCTS } from '../config.js';
import { isTradingDay, taipeiNow, WINDOW_END, WINDOW_START } from '../core/calendar.js';
import { diffCatalog, discoverProducts, findUnlisted, formatDiscovery, formatUnlisted, scanProducts } from '../core/changes.js';
import { buildCatalog, buildSubscriptionLines, catalogFromJSON, catalogToJSON, formatReport, LINE_MAX_MESSAGES, siblings, type Catalog, type Subscription } from '../core/report.js';
import { defaultShortName, seriesNameFromTitle } from '../core/naming.js';
import type { NavPoint, ProductConfig, ProductPage } from '../core/types.js';
import type { LineClient } from '../line/client.js';
import type { AppConfig } from '../core/app-config.js';
import { buildPerf, needsHistory, type FundPerf, type PerfDistPages, type PerfResult } from '../core/perf.js';
import type { NavHistory } from '../core/history.js';
import { holidayYears } from '../core/calendar.js';
import { updateProfiles, type ProfileDeps } from './profiles.js';
import { reviewFocus, updateMonthly, type MonthlyDeps } from './monthly.js';
import { distHistoryFromPage, sameDistHistory, type DistHistory } from '../core/dists.js';
import type { DistPage } from '../scraper/dist.js';
import { backfillCodes, pendingBackfill } from './backfill.js';
import { checkTrend, formatTrendMismatches, pickDists } from '../core/trend-check.js';
import { trackRecord } from '../core/track.js';

export interface RunState {
  status: 'running' | 'pending' | 'done' | 'failed';
  /** 當日第一次執行時，各標的在快照中的淨值日期；日期比它新才算「已更新」 */
  baseline?: Record<string, string>;
  attempts: number;
  pushed: boolean;
  lockedAt: number;
  /** 當日績效與撥回已抓過（一天一次，計畫 PR 3b） */
  perfDone?: boolean;
  /** 當日帳戶基本資料已檢查過（一天一次；實際每月才重掃 PDF，計畫 PR 10） */
  profilesDone?: boolean;
  /** 當日聚焦帳戶的月報已檢查過（每月 15 日以後每天一次，計畫 PR 11） */
  monthlyDone?: boolean;
  /** 當日已自動回補過（績效走勢 PR T1，一天一次，最多 DAILY_BACKFILL_LIMIT 檔） */
  backfillDone?: boolean;
  /** 當天已推過「排程出錯」（lockRun 會帶著舊欄位，saveRun 整份寫回時不會遺失） */
  crashNotified?: boolean;
}

/** 跟著快照一起保存的狀態。 */
export interface SnapshotMeta {
  catalog?: unknown;
  /** 尚未送達管理者的通知（新增／下架／掃描結果） */
  pendingNotices?: string[];
  /** 每週掃描已回報過的清單外 DMA，避免重複通知 */
  reportedUnlisted?: string[];
  /** 上次全站掃描日期 YYYY-MM-DD */
  lastScanDate?: string;
  /** 從官網商品清單自動加入的保單（完整列出） */
  autoProducts?: { code: string; name: string }[];
  /** 已回報過「沒有類全委」的官網商品名稱，避免重複通知 */
  reportedSkipped?: string[];
  /** 已回補成立以來淨值與撥回的代號（SPEC-v2 §3.14.1） */
  backfilled?: string[];
  /** 績效走勢核對不符已通知過的月份（代號 → YYYY-MM），同代號每月只通知一次 */
  trendAlerted?: Record<string, string>;
}

export interface Store {
  getSnapshot(): Promise<Record<string, NavPoint>>;
  getMeta(): Promise<SnapshotMeta>;
  saveSnapshot(funds: Record<string, NavPoint>, meta: Record<string, unknown>): Promise<void>;
  archive(date: string, funds: Record<string, NavPoint>): Promise<void>;
  /** 把每檔最新淨值併進 history/{code}（只寫有變化的），回傳寫入檔數 */
  saveHistory(points: Record<string, NavPoint>): Promise<number>;
  /** 取得當日執行鎖；已完成或他人正在執行時回傳 null */
  lockRun(date: string, nowMs: number): Promise<RunState | null>;
  saveRun(date: string, state: RunState): Promise<void>;
  /** 排程出錯通知一天一次：當天還沒標記就標記並回傳 true，已標記過回傳 false */
  markCrashNotified(date: string): Promise<boolean>;
  /** config/app（警語等）；讀不到時回傳預設值 */
  getAppConfig(): Promise<AppConfig>;
  /** 使用者訂閱；沒有任何訂閱時回傳 undefined */
  getUserSubs(userId: string): Promise<Subscription | undefined>;
  /** snapshots/latest.perf（沒有時回傳 {}） */
  getPerf(): Promise<Record<string, FundPerf>>;
  /** 在 snapshots/latest.pendingNotices 後面追加通知（下次推播帶出） */
  addNotices(notices: string[]): Promise<void>;
  /** 只寫 perf 欄位，其他欄位不動 */
  savePerf(perf: Record<string, FundPerf>): Promise<void>;
  /** 讀指定代號的 history/{code}（撥回公告沒有淨值時補基準日淨值用） */
  getHistories(codes: string[]): Promise<Record<string, NavHistory>>;
  /** 到價提醒（計畫 PR 13）：用最新淨值評估所有人的提醒，命中寫進 alertHits，回傳命中筆數 */
  evaluateAlerts(navs: Record<string, NavPoint>): Promise<number>;
  /** dists/{code}（績效走勢，SPEC-v2 §3.14.2）；沒有的代號不在結果裡 */
  getDists(codes: string[]): Promise<Record<string, DistHistory>>;
  saveDists(docs: Record<string, DistHistory>): Promise<void>;
  /** 整份寫入 history/{code}（回補用；每日的單筆合併仍用 saveHistory） */
  saveHistoryDocs(docs: Record<string, NavHistory>): Promise<void>;
  /** 在 snapshots/latest.backfilled 加上已回補的代號 */
  markBackfilled(codes: string[]): Promise<void>;
  /** 在 snapshots/latest.trendAlerted 記下這些代號本月已通知（其他代號不動） */
  markTrendAlerted(codes: string[], month: string): Promise<void>;
}

export interface JobDeps {
  store: Store;
  fetchProduct(code: string): Promise<ProductPage>;
  /** 官網投資型商品專區的商品名稱；未提供時不自動找新商品 */
  fetchProductList?(): Promise<string[]>;
  fetchNavs(codes: string[]): Promise<{ navs: Record<string, NavPoint>; failed: string[] }>;
  line?: LineClient;
  adminUserId?: string;
  now?: Date;
  /** 忽略交易日與時段檢查（手動實測用） */
  force?: boolean;
  /** 多少比例的標的淨值日期推進才算當日已更新 */
  updatedRatio?: number;
  monthlyPushLimit?: number;
  /** 保單頁讀不到任何標的時，等多久再重抓一次（毫秒），預設 EMPTY_RETRY_MS */
  emptyRetryMs?: number;
  /** 全站保單掃描間隔天數，0 表示不掃描 */
  scanEveryDays?: number;
  /** 這次一定掃描（含手動實測），用於部署後立刻找新商品 */
  scanNow?: boolean;
  /** 一檔的績效頁和撥回公告；未提供時不抓績效 */
  fetchPerfDist?(code: string): Promise<PerfDistPages>;
  /** 績效頁網址（存進 perf[code].sourceUrl） */
  perfSourceUrl?(code: string): string;
  /** 不等速報、這次一定抓績效（手動實測，PERF=1） */
  perfNow?: boolean;
  /** 抓績效的併發數 */
  perfConcurrency?: number;
  /** 帳戶基本資料與投資帳戶介紹 PDF（計畫 PR 10）；未提供時不更新 */
  profiles?: ProfileDeps;
  /** 不等速報、這次一定重掃全部投資帳戶介紹 PDF（手動實測，PROFILES=1） */
  profilesNow?: boolean;
  /** 聚焦帳戶的月報（計畫 PR 11）；未提供時不抓 */
  monthly?: MonthlyDeps;
  /** 不等速報、這次一定重抓聚焦帳戶的月報（手動實測，MONTHLY=1） */
  monthlyNow?: boolean;
  /** 回補成立以來淨值與撥回（績效走勢 PR T1）；未提供時不自動回補 */
  backfill?: {
    fetchNavRange(code: string, to: string): Promise<NavPoint[]>;
    fetchDistPage(code: string): Promise<DistPage | undefined>;
    /** 每天最多幾檔，預設 DAILY_BACKFILL_LIMIT */
    limit?: number;
    delayMs?: number;
    retryDelayMs?: number;
  };
  log?: (msg: string) => void;
}

export type JobResult =
  | { outcome: 'skipped'; reason: string }
  | {
      outcome: 'ran';
      status: RunState['status'];
      advanced: number;
      total: number;
      failed: string[];
      pushed: string | null;
      /** 這次一併送出的通知 */
      notices: string[];
    };

/**
 * 排程進入點。job 中途丟出錯誤（例如保單頁全空、程式錯誤）時，推一則「排程出錯」給比爾，
 * 同一天只推一次（比爾 2026/12/17），然後照樣丟出錯誤讓 Cloud Run 記成失敗。手動實測（FORCE）不推，看終端機就好。
 */
export async function runScrapeJob(deps: JobDeps): Promise<JobResult> {
  try {
    return await runScrapeJobOnce(deps);
  } catch (e) {
    if (!deps.force) await notifyCrash(deps, e).catch((n) => (deps.log ?? console.log)(`排程出錯通知失敗：${(n as Error).message}`));
    throw e;
  }
}

export const CRASH_LOG_CMD = 'gcloud run jobs executions list --job nav-scraper --region asia-east1 --limit 3';

async function notifyCrash(deps: JobDeps, e: unknown): Promise<void> {
  const log = deps.log ?? console.log;
  const now = deps.now ?? new Date();
  const { date, minutes } = taipeiNow(now);
  // Firestore 本身壞掉時標記不了，仍然要通知（最多每 15 分鐘一則，到 13:30 為止）
  const first = await deps.store.markCrashNotified(date).catch(() => true);
  if (!first) return;
  const hhmm = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const reason = errorText(e).slice(0, 300);
  const retry = minutes < WINDOW_END ? '13:30 前每 15 分鐘會自動重試，今天不再重複通知。' : '今天的抓取時段已結束。';
  const msg = `⚠️ 法巴淨值排程出錯（${date} ${hhmm}）\n${reason}\n${retry}\n查執行紀錄：${CRASH_LOG_CMD}`;
  await sendToAdmin(deps, [msg], log);
}

/** 錯誤訊息接上 cause：Node fetch 的網路／TLS 錯誤 message 只有「fetch failed」，原因在 cause 裡 */
export function errorText(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const c = e.cause;
  const cause = c instanceof Error ? `${c.message}${(c as { code?: string }).code ? ` (${(c as { code?: string }).code})` : ''}` : c !== undefined ? String(c) : '';
  return cause && !e.message.includes(cause) ? `${e.message}：${cause}` : e.message;
}

/** 官網短暫異常多半一兩分鐘內恢復；job 上限 10 分鐘，等 90 秒重抓一次仍有餘裕 */
export const EMPTY_RETRY_MS = 90_000;
/** 空白頁摘要最多記幾張（整批空白時內容通常一樣） */
const EXCERPT_LIMIT = 3;

/** 整頁讀不到任何標的，連一般基金、ETF 都沒有 */
const isBlankPage = (p: ProductPage) => p.funds.length === 0 && !p.others;

/**
 * 抓保單頁（這次掃描已抓到的直接用）。空白頁多半是網站暫時異常，不能當成全部下架：
 * 等一下只重抓那幾張，仍然空白才丟出錯誤（2026/12/24 12:45 整批空白，13:00 就恢復）。
 */
async function fetchProductPages(
  deps: JobDeps,
  codes: string[],
  scanned: Map<string, ProductPage>,
  log: (msg: string) => void,
): Promise<ProductPage[]> {
  const pages = await Promise.all(codes.map((c) => scanned.get(c.toUpperCase()) ?? deps.fetchProduct(c)));
  const logEmpty = (empty: ProductPage[]) => {
    for (const p of empty.slice(0, EXCERPT_LIMIT)) log(`${p.code} 保單頁空白，${p.excerpt ?? '沒有網頁摘要'}`);
  };
  const first = pages.filter(isBlankPage);
  if (!first.length) return pages;

  const waitMs = deps.emptyRetryMs ?? EMPTY_RETRY_MS;
  log(`保單頁沒有任何標的 ${first.length}/${pages.length} 張，${waitMs / 1000} 秒後重抓：${first.map((p) => p.code).join(', ')}`);
  logEmpty(first);
  await new Promise((r) => setTimeout(r, waitMs));

  const retried = await Promise.all(pages.map((p, i) => (isBlankPage(p) ? deps.fetchProduct(codes[i]) : p)));
  const still = retried.filter(isBlankPage);
  if (still.length) {
    logEmpty(still);
    throw new Error(`保單頁沒有任何標的：${still.map((p) => p.code).join(', ')}`);
  }
  log(`重抓後 ${first.length} 張保單頁都恢復正常`);
  return retried;
}

async function runScrapeJobOnce(deps: JobDeps): Promise<JobResult> {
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

  const [snapshot, meta] = await Promise.all([deps.store.getSnapshot(), deps.store.getMeta()]);
  const notices = [...(meta.pendingNotices ?? [])];
  let reportedUnlisted = meta.reportedUnlisted ?? [];
  let reportedSkipped = meta.reportedSkipped ?? [];
  let lastScanDate = meta.lastScanDate;
  let autoProducts = meta.autoProducts ?? [];
  const products: ProductConfig[] = [
    ...PRODUCTS,
    ...autoProducts
      .filter((a) => !PRODUCTS.some((p) => p.code.toUpperCase() === a.code.toUpperCase()))
      .map((a) => ({ code: a.code, seriesName: a.name, complete: true })),
  ];

  // 每週全站掃描：官網商品清單上的新商品自動加入；清單外含新 DMA 的保單通知管理者
  const scanEvery = deps.scanEveryDays ?? 7;
  const scanned = new Map<string, ProductPage>();
  const scanDue = !!deps.scanNow || (scanEvery > 0 && !deps.force && daysBetween(lastScanDate, date) >= scanEvery);
  if (scanDue) {
    for (const p of await scanProducts(deps.fetchProduct, new Set(products.map((p) => p.code.toUpperCase())))) scanned.set(p.code, p);
    if (deps.fetchProductList) {
      try {
        const names = await deps.fetchProductList();
        const known = new Set(products.map((p) => p.seriesName ?? '').filter(Boolean));
        // 設定檔裡的保單沒有寫名稱，從保單頁標題取得
        // 有任何一張讀不到就整週略過，避免把已有的商品誤判成新商品或「沒有類全委」
        for (const p of products.filter((p) => !p.seriesName)) {
          const page = await deps.fetchProduct(p.code);
          if (isBlankPage(page)) throw new Error(`${p.code} 保單頁空白`);
          scanned.set(p.code.toUpperCase(), page);
          known.add(seriesNameFromTitle(page.title));
        }
        const found = discoverProducts(names, [...scanned.values()], known);
        const skipped = found.skipped.filter((n) => !reportedSkipped.includes(n));
        notices.push(...formatDiscovery({ added: found.added, skipped }, scanned));
        reportedSkipped = [...new Set([...reportedSkipped, ...skipped])];
        products.push(...found.added);
        autoProducts = [...autoProducts, ...found.added.map((p) => ({ code: p.code, name: p.seriesName }))];
        log(`官網商品清單 ${names.length} 個，自動加入 ${found.added.length} 個`);
      } catch (e) {
        log(`讀取官網商品清單失敗，本週略過：${(e as Error).message}`);
      }
    }
  }

  const pages = await fetchProductPages(deps, products.map((p) => p.code), scanned, log);
  // 頁面正常但只有一般基金或 ETF：這張保單目前沒有類全委，略過即可，不中止
  for (const p of pages.filter((p) => p.funds.length === 0 && p.others))
    console.warn(`${p.code} 只有一般基金或 ETF（${p.others} 列），沒有類全委，略過`);
  const catalog = buildCatalog(products, pages);
  const codes = [...catalog.funds.keys()];

  // 新增／下架偵測，結果累積到下一次成功推播
  notices.push(...diffCatalog(meta.catalog ? catalogFromJSON(meta.catalog) : undefined, catalog));
  if (scanDue) {
    const listed = new Set(products.map((p) => p.code.toUpperCase()));
    const found = findUnlisted([...scanned.values()].filter((p) => !listed.has(p.code)), catalog)
      .map((p) => ({ ...p, newCodes: p.newCodes.filter((c) => !reportedUnlisted.includes(c)) }))
      .filter((p) => p.newCodes.length);
    notices.push(...formatUnlisted(found));
    reportedUnlisted = [...new Set([...reportedUnlisted, ...found.flatMap((p) => p.newCodes)])].sort();
    lastScanDate = date;
    log(`全站掃描：清單外新發現 ${found.length} 張保單`);
  }
  // 每年年底提醒比爾補隔年假日表（比爾 2026/12/17）：12/1～12/7 這一週，隔年還沒有假日表就每天附在比爾的速報裡。
  // 過了年還沒補（今年沒有假日表）則每天提醒，因為休市日和撥回基準日都會算錯。
  const year = Number(date.slice(0, 4));
  const reminderWeek = date.slice(5, 7) === '12' && Number(date.slice(8, 10)) <= 7;
  const missing = [year, ...(reminderWeek ? [year + 1] : [])].filter((y) => !holidayYears().has(y));
  for (const y of missing) {
    const msg = `📅 年度提醒：請補 ${y} 年（民國 ${y - 1911} 年）假日表。把人事行政總處的辦公日曆表傳給 Claude 更新 src/core/calendar.ts，不然休市日和撥回基準日可能算錯。`;
    if (!notices.includes(msg)) notices.push(msg);
  }
  let noticesSent = false;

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
    const opts = { nameOverrides: NAME_OVERRIDES, footer: (await deps.store.getAppConfig()).disclaimers.report };
    const texts = withNotices(formatReport(buildSubscriptionLines(catalog, snapshot, sub, opts), opts), notices);
    if (await sendToAdmin(deps, texts, log)) {
      run.pushed = true;
      pushed = 'report';
      noticesSent = true;
    }
  }

  if (advanced === codes.length) run.status = 'done';
  else if (isLast) {
    if (!run.pushed) {
      const msg = `⚠️法巴淨值 ${date} 抓取未完成\n已更新 ${advanced}/${codes.length} 檔，失敗 ${failed.length} 檔。\n${staleLine(codes.filter((c) => !isAdvanced(c)))}\n好友查詢會先顯示最近一次成功的資料。`;
      if (await sendToAdmin(deps, withNotices([msg], notices), log)) {
        pushed = 'failure-notice';
        noticesSent = true;
      }
    }
    run.status = run.pushed ? 'done' : 'failed';
  } else run.status = 'pending';

  // 只保留目前清單上的標的，已下架的從 funds 拿掉（archive、history 用同一份）
  const latest = Object.fromEntries(codes.filter((c) => snapshot[c]).map((c) => [c, snapshot[c]]));

  await deps.store.saveSnapshot(latest, {
    updatedAt: now.toISOString(),
    products: pages.map((p) => p.code),
    catalog: catalogToJSON(catalog),
    pendingNotices: noticesSent ? [] : notices,
    reportedUnlisted,
    reportedSkipped,
    lastScanDate,
    autoProducts,
  });
  await deps.store.archive(date, latest);
  // 每日淨值保留（SPEC §2.3）：失敗不影響速報，只記錄
  try {
    const written = await deps.store.saveHistory(latest);
    if (written) log(`淨值紀錄更新 ${written} 檔`);
  } catch (e) {
    log(`淨值紀錄寫入失敗：${(e as Error).message}`);
  }
  // 到價提醒：每條提醒對同一個淨值日期只評估一次，所以每次執行都跑也不會重複；失敗不影響速報
  try {
    const hits = await deps.store.evaluateAlerts(latest);
    if (hits) log(`到價提醒命中 ${hits} 筆`);
  } catch (e) {
    log(`到價提醒評估失敗：${(e as Error).message}`);
  }
  if (!deps.force) await deps.store.saveRun(date, run);

  // 績效與撥回（計畫 PR 3b）：放在最後。快照、淨值紀錄、提醒、runs（含 pushed）都已存好，
  // 就算官網很慢、這一段逾時被砍，也不會重複推播或少存淨值。
  // status 是 done 才抓，一天一次：全部代號淨值都更新了，或當天最後一次執行且已推播（沒推播是 failed，不抓，同改前）。
  // 不在推播當下抓：80% 更新就推播，那時還有代號停在舊日期，拿舊淨值去核對新績效會誤報
  // （2026/12/21：96/105 時推播並核對，7 檔淨值還在 12/16、12:45 才補到）。
  if (deps.fetchPerfDist && !run.perfDone && (run.status === 'done' || deps.perfNow)) {
    try {
      const r = await updatePerf(deps, codes, latest, log);
      run.perfDone = true;
      if (!deps.force) await deps.store.saveRun(date, run);
      // 全部失敗：比爾隔天的速報最後加一行（當天速報已送出）
      if (r.updated === 0 && codes.length)
        await deps.store.addNotices([`⚠️ ${date} 績效資料未更新（${r.failed.length} 檔都沒抓到），沿用前一次的資料。`]);
      // 長期紀錄（單檔查詢的亮點用）：失敗時這幾句當天不出現，不影響其他步驟
      if (r.updated > 0) {
        try {
          await updateTracks(deps, catalog, latest, r.perf, r.failed, meta, log);
        } catch (e) {
          log(`長期紀錄計算失敗：${(e as Error).message}`);
        }
      }
      // 每日核對（績效走勢 PR T2）：只核對已回補的代號；失敗不影響其他步驟
      if (r.updated > 0) {
        try {
          await checkTrends(deps, catalog, latest, r.perf, r.failed, codes.filter((c) => !isAdvanced(c)), meta, date, log);
        } catch (e) {
          log(`績效走勢核對失敗：${(e as Error).message}`);
        }
      }
    } catch (e) {
      log(`績效抓取失敗：${(e as Error).message}`);
    }
  }

  // 帳戶基本資料與撥回基準日規則（計畫 PR 10）：一樣放在速報之後；每天檢查一次，實際上每月才重掃 PDF
  if (deps.profiles && !run.profilesDone && (run.pushed || run.status === 'done' || deps.profilesNow)) {
    try {
      const r = await updateProfiles(deps.profiles, catalog, date, { force: deps.profilesNow, log });
      run.profilesDone = true;
      if (!deps.force) await deps.store.saveRun(date, run);
      if (r.notices.length) await deps.store.addNotices(r.notices);
    } catch (e) {
      log(`帳戶基本資料更新失敗：${(e as Error).message}`);
    }
  }

  // 聚焦帳戶的月報（計畫 PR 11）：一樣放在速報之後；每月 15 日以後每天檢查，讀到上個月的就不再抓
  if (deps.monthly && !run.monthlyDone && (run.pushed || run.status === 'done' || deps.monthlyNow)) {
    try {
      const nameOf = (c: string) => {
        const f = catalog.funds.get(c);
        return f ? defaultShortName(f) : c;
      };
      // 先輪替聚焦清單（每月一次），換上的帳戶這次就一起抓月報
      const focus = await reviewFocus(deps.monthly, catalog, date, { nameOf });
      const r = await updateMonthly(deps.monthly, catalog, date, { force: deps.monthlyNow, log, nameOf, focusChanged: focus.added.length > 0 || focus.removed.length > 0 });
      run.monthlyDone = true;
      if (!deps.force) await deps.store.saveRun(date, run);
      const notices = [...focus.notices, ...r.notices];
      if (notices.length) await deps.store.addNotices(notices);
    } catch (e) {
      log(`帳戶月報更新失敗：${(e as Error).message}`);
    }
  }

  // 回補成立以來淨值與撥回（績效走勢 PR T1）：一樣放在速報與存檔之後；每天最多 10 檔還沒回補過的代號，
  // 新上架的代號會在這裡自動補上；比爾跑過 backfill:full 之後平常是 0 檔。失敗的下次再補，不影響速報。
  if (deps.backfill && !run.backfillDone && (run.pushed || run.status === 'done')) {
    try {
      const pending = pendingBackfill(codes, meta.backfilled, deps.backfill.limit);
      if (pending.length) {
        const r = await backfillCodes(
          {
            fetchNavRange: deps.backfill.fetchNavRange,
            fetchDistPage: deps.backfill.fetchDistPage,
            getHistories: deps.store.getHistories,
            getDists: deps.store.getDists,
            saveHistoryDocs: deps.store.saveHistoryDocs,
            saveDists: deps.store.saveDists,
            // 每檔寫完就記下，排程中途逾時也不會重抓
            onDone: (c) => deps.store.markBackfilled([c]),
            log,
          },
          pending,
          { to: date, write: true, delayMs: deps.backfill.delayMs, retryDelayMs: deps.backfill.retryDelayMs },
        );
        log(`自動回補：${r.done.length}/${pending.length} 檔${r.failed.length ? `，失敗 ${r.failed.map((f) => f.code).join('、')}（明天再補）` : ''}`);
      }
      run.backfillDone = true;
      if (!deps.force) await deps.store.saveRun(date, run);
    } catch (e) {
      log(`自動回補失敗：${(e as Error).message}`);
    }
  }

  return { outcome: 'ran', status: run.status, advanced, total: codes.length, failed, pushed, notices: noticesSent ? notices : [] };
}

/**
 * 績效走勢每日核對（SPEC-v2 §3.14）：已回補的代號，自己算「近一年」「今年以來」含撥回報酬，
 * 跟剛抓到的官網績效比，差超過 0.05 個百分點就附在比爾隔天的速報通知；同一代號每月只通知一次。
 */
async function checkTrends(
  deps: JobDeps,
  catalog: Catalog,
  navs: Record<string, NavPoint>,
  perf: Record<string, FundPerf>,
  failed: string[],
  stale: string[],
  meta: SnapshotMeta,
  date: string,
  log: (m: string) => void,
) {
  const month = date.slice(0, 7);
  const alerted = meta.trendAlerted ?? {};
  // 只核對今天有抓到官網績效的代號（失敗的沿用舊值，不能拿來比），已下架的略過。
  // 今天淨值沒更新的代號（最後一次執行仍停在舊日期）也略過：快照是舊日期、官網績效是新的，比了會誤報。
  // 略過幾檔照實印在 log，不靜默。
  const skip = new Set([...failed, ...stale]);
  const eligible = (meta.backfilled ?? []).filter((c) => perf[c] && catalog.funds.has(c) && alerted[c] !== month);
  const codes = eligible.filter((c) => !skip.has(c));
  const skipped = eligible.length - codes.length;
  const skipNote = skipped ? `，略過 ${skipped} 檔（績效沒抓到或淨值未更新）` : '';
  if (!codes.length) {
    if (skipped) log(`績效走勢核對：0 檔${skipNote}`);
    return;
  }
  const groups = Object.fromEntries(codes.map((c) => [c, siblings(catalog, c)]));
  const distCodes = [...new Set(codes.flatMap((c) => [c, ...groups[c]]))];
  const [histories, dists] = await Promise.all([deps.store.getHistories(codes), deps.store.getDists(distCodes)]);
  const found = codes.flatMap((c) =>
    checkTrend(c, histories[c], pickDists(c, groups[c], navs, dists), perf[c].withDist, perf[c].asOf),
  );
  log(`績效走勢核對：${codes.length} 檔，不符 ${new Set(found.map((m) => m.code)).size} 檔${skipNote}`);
  if (!found.length) return;
  await deps.store.addNotices([formatTrendMismatches(found)]);
  await deps.store.markTrendAlerted([...new Set(found.map((m) => m.code))], month);
}

/**
 * 滾動三年與連續撥回（SPEC-v2 §3.4.1）：寫進 perf[code].track。只算已回補成立以來淨值的代號，
 * 沒回補的淨值紀錄不是從成立開始。今天績效沒抓到的代號整筆沿用舊值，不重算。
 */
async function updateTracks(
  deps: JobDeps,
  catalog: Catalog,
  navs: Record<string, NavPoint>,
  perf: Record<string, FundPerf>,
  failed: string[],
  meta: SnapshotMeta,
  log: (m: string) => void,
) {
  const codes = (meta.backfilled ?? []).filter((c) => perf[c] && catalog.funds.has(c) && !failed.includes(c));
  if (!codes.length) return;
  const groups = Object.fromEntries(codes.map((c) => [c, siblings(catalog, c)]));
  const [histories, dists] = await Promise.all([
    deps.store.getHistories(codes),
    deps.store.getDists([...new Set(codes.flatMap((c) => [c, ...groups[c]]))]),
  ]);
  const next = { ...perf };
  let n = 0;
  for (const c of codes) {
    const track = trackRecord(histories[c], pickDists(c, groups[c], navs, dists), perf[c].asOf);
    if (track) (next[c] = { ...perf[c], track }), n++;
  }
  if (n) await deps.store.savePerf(next);
  log(`長期紀錄更新 ${n} 檔`);
}

/** 有限併發抓全部代號的績效頁和撥回公告，組成 perf 寫回（單檔失敗沿用舊值）。 */
async function updatePerf(deps: JobDeps, codes: string[], navs: Record<string, NavPoint>, log: (m: string) => void) {
  const started = Date.now();
  const results: Record<string, PerfResult> = {};
  const queue = [...codes];
  await Promise.all(
    Array.from({ length: Math.min(deps.perfConcurrency ?? 4, queue.length) }, async () => {
      for (let code = queue.shift(); code; code = queue.shift()) {
        try {
          results[code] = { ok: true, pages: await deps.fetchPerfDist!(code) };
        } catch (e) {
          results[code] = { ok: false, error: (e as Error).message };
        }
      }
    }),
  );
  const [prev, histories] = await Promise.all([deps.store.getPerf(), deps.store.getHistories(needsHistory(results))]);
  const r = buildPerf(prev, results, navs, deps.perfSourceUrl ?? (() => ''), histories);
  await deps.store.savePerf(r.perf);
  // 撥回公告頁列的是成立以來全部撥回：整份存進 dists/{code}，沒變不寫（績效走勢，SPEC-v2 §3.14.2）。失敗不影響績效
  try {
    const pages = Object.entries(results).flatMap(([c, x]) => (x.ok && x.pages.dist ? [[c, distHistoryFromPage(x.pages.dist)] as const] : []));
    const old = pages.length ? await deps.store.getDists(pages.map(([c]) => c)) : {};
    const changed = Object.fromEntries(pages.filter(([c, d]) => !sameDistHistory(old[c], d)));
    if (Object.keys(changed).length) await deps.store.saveDists(changed);
  } catch (e) {
    log(`撥回紀錄寫入失敗：${(e as Error).message}`);
  }
  log(`績效更新 ${r.updated}/${codes.length} 檔，失敗 ${r.failed.length} 檔，耗時 ${Math.round((Date.now() - started) / 1000)} 秒`);
  return r;
}

/** 「抓取未完成」列出還沒更新的代號，最多 30 個（比爾 2026/12/17） */
export function staleLine(codes: string[], max = 30): string {
  const shown = codes.slice(0, max).join('、');
  return `未更新：${shown}${codes.length > max ? ` 等 ${codes.length} 檔` : ''}`;
}

/** 通知放在最後一則；超過 5 則訊息時併入最後一則。 */
function withNotices(texts: string[], notices: string[]): string[] {
  if (!notices.length) return texts;
  const note = notices.join('\n\n');
  if (texts.length < LINE_MAX_MESSAGES) return [...texts, note];
  return [...texts.slice(0, -1), `${texts.at(-1)}\n\n${note}`.slice(0, 5000)];
}

function daysBetween(from: string | undefined, to: string): number {
  if (!from) return Infinity;
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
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
