/**
 * 帳戶月報（計畫 PR 11）：聚焦清單的帳戶每月 15 日以後每天檢查一次，讀到上個月的月報就存進 labels/{account}.monthly。
 * 月報網址固定、就地覆蓋：同一帳戶先試代表代號，沒有再試同組其他代號。
 */
import { createHash } from 'node:crypto';
import type { Catalog } from '../core/report.js';
import { monthlyFacts } from '../core/label.js';
import { accountCodes, capitalRows, classesOutdated, classesStale, diffMonthly, monthlyDue, monthlyUrl, previousMonth, spiceOf, subscriberRanking, volExpected, type MonthlyClass, type MonthlyFacts, type MonthlyReport, type StoredMonthly } from '../core/monthly.js';

export interface MonthlyDeps {
  fetchPdf(url: string): Promise<Uint8Array>;
  parsePdf(bytes: Uint8Array): Promise<MonthlyReport | undefined>;
  /** 聚焦清單（帳戶代號）；Firestore 還沒有時用 DEFAULT_FOCUS */
  getFocus(): Promise<string[]>;
  getMonthly(accounts: string[]): Promise<Record<string, StoredMonthly>>;
  saveMonthly(items: Record<string, StoredMonthly>): Promise<void>;
  /** 存 PDF 原檔備查（reports/{yyyy-mm}/{代號}.pdf，同內容不重存）；未提供時不存 */
  archivePdf?(code: string, month: string, bytes: Uint8Array, sha256: string): Promise<void>;
  /** 速報快照的 focusIndex（每個代號 → 帳戶、一年波動、辣度），單檔文字查詢用；未提供時不寫 */
  saveFocusIndex?(index: Record<string, FocusIndexEntry>): Promise<void>;
  /** 聚焦清單每月增補（計畫 PR 12）；三個都提供時才做 */
  getFocusMeta?(): Promise<{ reviewedMonth?: string; topN?: number; minCount?: number }>;
  saveFocus?(codes: string[], reviewedMonth: string): Promise<void>;
  getAllSubs?(): Promise<{ codes: string[]; series: string[] }[]>;
}

export interface FocusIndexEntry {
  account: string;
  vol1y?: number;
  spice?: string;
  facts?: MonthlyFacts;
}

/** 月報固定附撥回組成表（收益／本金比例）的投信：讀不到就是版面改了 */
const CAPITAL_HOUSES = ['貝萊德', '台新', '富達', '安聯', '復華', '施羅德'];

/** 換上聚焦清單至少要幾人訂閱（settings/focus.minCount 可調） */
export const DEFAULT_MIN_SUBSCRIBERS = 3;
/** 聚焦清單固定檔數（settings/focus.topN 可調） */
export const DEFAULT_FOCUS_SIZE = 8;

/**
 * 聚焦清單每月輪替（SPEC §3.11 規則 2～5，比爾 2026/12/17）：清單固定 8 檔。每月 15 日以後第一次執行時，
 * 不在清單裡的帳戶若單檔訂閱人數（至少 minCount，預設 3）超過清單中人數最少的那檔，就把那檔換下來；
 * 一直換到沒有人超過為止。人數相同不換。清單不足 8 檔時先補滿，超過 8 檔時先拿掉人數最少的。
 * 換下時人數並列，先拿掉清單裡排在後面（較晚加入）的。回傳換上、換下的帳戶，通知附在比爾的速報。
 */
export async function reviewFocus(
  deps: MonthlyDeps,
  catalog: Catalog,
  date: string,
  opts: { force?: boolean; nameOf?: (code: string) => string } = {},
): Promise<{ added: { code: string; count: number }[]; removed: { code: string; count: number }[]; notices: string[] }> {
  const none = { added: [], removed: [], notices: [] };
  if (!deps.getFocusMeta || !deps.saveFocus || !deps.getAllSubs) return none;
  const month = date.slice(0, 7);
  if (!opts.force && Number(date.slice(8, 10)) < 15) return none;
  const meta = await deps.getFocusMeta();
  if (!opts.force && meta.reviewedMonth === month) return none;
  const size = meta.topN ?? DEFAULT_FOCUS_SIZE;
  // 訂閱人數太少（例如上線前只有比爾自己和測試帳號）時不換，免得一兩個人就把清單換掉
  const minCount = meta.minCount ?? DEFAULT_MIN_SUBSCRIBERS;
  const ranking = subscriberRanking(catalog, await deps.getAllSubs());
  const groupOf = (c: string) => (catalog.funds.has(c) ? accountCodes(catalog, c) : [c]);
  const countOf = (c: string) => {
    const codes = groupOf(c);
    return Math.max(0, ...ranking.filter((t) => codes.includes(t.code)).map((t) => t.count));
  };
  const list = (await deps.getFocus()).map((code) => ({ code, count: countOf(code) }));
  const covered = (c: string) => list.some((f) => f.code === c || groupOf(f.code).includes(c));
  const added: { code: string; count: number }[] = [];
  const removed: { code: string; count: number }[] = [];
  // 人數最少的那檔；並列時取清單裡排在後面的
  const lowest = () => list.reduce((lo, f, i) => (f.count <= list[lo].count ? i : lo), 0);
  while (list.length > size) removed.push(...list.splice(lowest(), 1));
  for (const t of ranking) {
    if (t.count < minCount) break;
    if (covered(t.code)) continue;
    if (list.length < size) {
      list.push(t);
      added.push(t);
      continue;
    }
    const lo = lowest();
    if (t.count <= list[lo].count) break;
    // 換上的排到最後，清單維持「越後面越晚加入」，下次並列時先換下它
    removed.push(...list.splice(lo, 1));
    list.push(t);
    added.push(t);
  }
  await deps.saveFocus(list.map((f) => f.code), month);
  const nameOf = opts.nameOf ?? ((c: string) => c);
  const fmt = (xs: { code: string; count: number }[]) => xs.map((a) => `${nameOf(a.code)}（${a.count} 人）`).join('、');
  const notices: string[] = [];
  if (added.length || removed.length) {
    notices.push(
      `⭐ 聚焦標的輪替（固定 ${size} 檔，依單檔訂閱人數）：` +
        [added.length && `換上 ${fmt(added)}`, removed.length && `換下 ${fmt(removed)}`].filter(Boolean).join('；'),
    );
  }
  return { added, removed, notices };
}

export async function updateMonthly(
  deps: MonthlyDeps,
  catalog: Catalog,
  date: string,
  opts: { force?: boolean; log?: (m: string) => void; nameOf?: (code: string) => string; focusChanged?: boolean } = {},
): Promise<{ updated: string[]; failed: string[]; notices: string[] }> {
  const log = opts.log ?? console.log;
  const nameOf = opts.nameOf ?? ((c: string) => c);
  // 清單裡的代號就是帳戶代表代號（labels/{代號}）；已下架的略過，同一帳戶列了兩個代號時只留第一個
  const focus: string[] = [];
  for (const c of await deps.getFocus()) {
    if (!catalog.funds.has(c) || focus.some((f) => accountCodes(catalog, f).includes(c))) continue;
    focus.push(c);
  }
  const prev = await deps.getMonthly(focus);
  const due = opts.force ? focus : focus.filter((a) => monthlyDue(prev[a], date) || classesStale(prev[a]) || classesOutdated(prev[a]));
  const updated: string[] = [];
  const failed: string[] = [];
  const notices: string[] = [];
  const next: Record<string, StoredMonthly> = {};
  // 月份用月報的資料日期（2026/11/30 → 2026-11）；存檔失敗不影響標示
  const archive = async (code: string, reportDate: string, b: Uint8Array, sha256: string) => {
    if (!deps.archivePdf) return;
    await deps.archivePdf(code, reportDate.slice(0, 7).replace('/', '-'), b, sha256).catch((e) => log(`${code} 月報存檔失敗：${(e as Error).message}`));
  };

  for (const account of due) {
    // 同帳戶的全部撥回方式（含累積、N 類型），代表代號排第一：先抓它，沒有月報再試其他代號
    const codes = accountCodes(catalog, account);
    let bytes: Uint8Array | undefined;
    let url = '';
    for (const c of codes) {
      url = monthlyUrl(c);
      bytes = await deps.fetchPdf(url).catch((e) => (log(`${c} 月報下載失敗：${(e as Error).message}`), undefined));
      if (bytes) break;
    }
    if (!bytes) {
      failed.push(account);
      continue;
    }
    const hash = createHash('sha256').update(bytes).digest('hex');
    const old = prev[account];
    // 還是同一份，明天再試；舊資料還沒有各代號規模（classes），或其他代號的月報還是舊的，照樣讀
    if (old?.pdfHash === hash && !classesOutdated(old) && !classesStale(old) && !opts.force) continue;
    const report = await deps.parsePdf(bytes).catch((e) => (log(`${account} 月報解析錯誤：${(e as Error).message}`), undefined));
    if (!report?.reportDate) {
      log(`${account} 月報解析失敗（${url}）`);
      failed.push(account);
      continue;
    }
    // 檔案變了但資料日期沒比手上的新（例如官網更正版面）：照存，但不當成新月份通知
    if (!opts.force && old && report.reportDate < old.report.reportDate) {
      log(`${account} 月報資料日期 ${report.reportDate} 比手上的 ${old.report.reportDate} 舊，略過`);
      continue;
    }
    await archive(/DMA\d{3}/.exec(url)?.[0] ?? account, report.reportDate, bytes, hash);
    // 同帳戶其他代號的月報也讀：各級別規模不同，標示的淨重要逐代號列（比爾 2026/12/17）
    const classes: MonthlyClass[] = [];
    for (const c of codes) {
      const u = monthlyUrl(c);
      if (u === url) {
        classes.push({ code: c, ...(report.aum ? { aum: report.aum } : {}), reportDate: report.reportDate, pdfUrl: u, facts: monthlyFacts(report) });
        continue;
      }
      const b = await deps.fetchPdf(u).catch((e) => (log(`${c} 月報下載失敗：${(e as Error).message}`), undefined));
      // 跟代表代號同一份檔（例如月撥現／轉投入共用）就不再解析，也不另外存檔
      const h = b && createHash('sha256').update(b).digest('hex');
      const same = h === hash;
      const r = same ? report : b && (await deps.parsePdf(b).catch((e) => (log(`${c} 月報解析錯誤：${(e as Error).message}`), undefined)));
      if (!r?.reportDate) {
        log(`${c} 月報讀不到，淨重不列這個代號`);
        continue;
      }
      if (r.reportDate !== report.reportDate) log(`${c} 月報資料日期 ${r.reportDate} 跟 ${url.match(/DMA\d{3}/)?.[0]} 的 ${report.reportDate} 不同，明天再讀一次`);
      classes.push({ code: c, ...(r.aum ? { aum: r.aum } : {}), reportDate: r.reportDate, pdfUrl: u, facts: monthlyFacts(r) });
      if (!same && b && h) await archive(c, r.reportDate, b, h);
    }
    next[account] = { account, codes, report, pdfUrl: url, pdfHash: hash, parsedAt: date, classes };
    updated.push(account);
    if (!old || old.report.reportDate !== report.reportDate) {
      const n = diffMonthly(nameOf(account), old?.report, report);
      if (n) notices.push(n);
    }
    // 版面改了的徵兆：配置或績效讀不到就請比爾看一下（不猜）
    // 成立未滿一年的帳戶月報寫 0.00%（解析成沒有），不算讀不到
    const missing = [!report.allocation.length && !report.allocationInImage && '資產配置', !report.aum && '規模', report.vol1y == null && volExpected(report) && '一年波動', !capitalRows(report) && CAPITAL_HOUSES.includes(report.house ?? '') && !/^累積/.test(catalog.funds.get(/DMA\d{3}/.exec(url)?.[0] ?? '')?.variant ?? '') && '撥回含本金比例'].filter(Boolean);
    // 同一份月報重讀（只為了補其他代號）時不重複通知
    if (missing.length && old?.pdfHash !== hash) notices.push(`⚠️ ${nameOf(account)} 月報讀不到：${missing.join('、')}（${url}），可能是版面改了。`);
  }

  if (Object.keys(next).length) await deps.saveMonthly(next);
  // 清單換過帳戶時也重寫，換下的帳戶不再顯示辣度
  if (deps.saveFocusIndex && (Object.keys(next).length || opts.force || opts.focusChanged)) {
    const index: Record<string, FocusIndexEntry> = {};
    for (const a of focus) {
      const m = next[a] ?? prev[a];
      if (!m) continue;
      // 以目錄為準（跟 API 一致）：月報存檔後才上架的新級別也查得到辣度
      for (const c of accountCodes(catalog, a)) index[c] ??= JSON.parse(JSON.stringify({ account: a, vol1y: m.report.vol1y, spice: spiceOf(m.report.vol1y), facts: m.classes?.find((x) => x.code === c)?.facts }));
    }
    await deps.saveFocusIndex(index);
  }
  if (due.length) log(`帳戶月報：檢查 ${due.length} 檔，更新 ${updated.length} 檔，失敗 ${failed.length} 檔`);
  // 月底（28 日起每個交易日）還沒有上個月月報的帳戶才通知：下載或解析失敗，或官網還放著舊的那份；平常每天重試即可
  const lastDays = Number(date.slice(8, 10)) >= 28;
  const want = previousMonth(date);
  const stale = focus.filter((a) => {
    const have = next[a] ?? prev[a];
    return !have || have.report.reportDate.slice(0, 7) < want;
  });
  if (stale.length && lastDays) notices.push(`⚠️ 帳戶月報這個月還沒讀到 ${want} 的：${stale.map(nameOf).join('、')}。`);
  return { updated, failed, notices };
}
