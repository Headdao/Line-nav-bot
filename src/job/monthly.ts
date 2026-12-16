/**
 * 帳戶月報（計畫 PR 11）：聚焦清單的帳戶每月 15 日以後每天檢查一次，讀到上個月的月報就存進 labels/{account}.monthly。
 * 月報網址固定、就地覆蓋：同一帳戶先試代表代號，沒有再試同組其他代號。
 */
import { createHash } from 'node:crypto';
import type { Catalog } from '../core/report.js';
import { accountCodes, diffMonthly, monthlyDue, monthlyUrl, previousMonth, volExpected, type MonthlyReport, type StoredMonthly } from '../core/monthly.js';

export interface MonthlyDeps {
  fetchPdf(url: string): Promise<Uint8Array>;
  parsePdf(bytes: Uint8Array): Promise<MonthlyReport | undefined>;
  /** 聚焦清單（帳戶代號）；Firestore 還沒有時用 DEFAULT_FOCUS */
  getFocus(): Promise<string[]>;
  getMonthly(accounts: string[]): Promise<Record<string, StoredMonthly>>;
  saveMonthly(items: Record<string, StoredMonthly>): Promise<void>;
  /** 存 PDF 原檔備查（reports/{account}/{yyyy-mm}.pdf）；未提供時不存 */
  archivePdf?(account: string, month: string, bytes: Uint8Array): Promise<void>;
}

export async function updateMonthly(
  deps: MonthlyDeps,
  catalog: Catalog,
  date: string,
  opts: { force?: boolean; log?: (m: string) => void; nameOf?: (code: string) => string } = {},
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
  const due = opts.force ? focus : focus.filter((a) => monthlyDue(prev[a], date));
  const updated: string[] = [];
  const failed: string[] = [];
  const notices: string[] = [];
  const next: Record<string, StoredMonthly> = {};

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
    if (old?.pdfHash === hash && !opts.force) continue; // 還是同一份，明天再試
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
    next[account] = { account, codes, report, pdfUrl: url, pdfHash: hash, parsedAt: date };
    updated.push(account);
    if (deps.archivePdf) await deps.archivePdf(account, report.reportDate.slice(0, 7).replace('/', '-'), bytes).catch((e) => log(`${account} 月報備份失敗：${(e as Error).message}`));
    if (!old || old.report.reportDate !== report.reportDate) {
      const n = diffMonthly(nameOf(account), old?.report, report);
      if (n) notices.push(n);
    }
    // 版面改了的徵兆：配置或績效讀不到就請比爾看一下（不猜）
    // 成立未滿一年的帳戶月報寫 0.00%（解析成沒有），不算讀不到
    const missing = [!report.allocation.length && '資產配置', !report.aum && '規模', report.vol1y == null && volExpected(report) && '一年波動'].filter(Boolean);
    if (missing.length) notices.push(`⚠️ ${nameOf(account)} 月報讀不到：${missing.join('、')}（${url}），可能是版面改了。`);
  }

  if (Object.keys(next).length) await deps.saveMonthly(next);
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
