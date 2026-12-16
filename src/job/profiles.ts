/**
 * 帳戶基本資料與撥回基準日規則（計畫 PR 10、SPEC §3.10）：每月掃一次投資帳戶介紹 PDF。
 *
 * - 一組代號（月撥現／轉投入同淨值）讀一次帳戶頁 mcp01：拿 RR、受託投信等，以及投資帳戶介紹 PDF 的連結。
 * - PDF 下載後算 SHA-256，跟上次一樣就不重新解析（撥回年率每年 10 月可能調整，所以每月比一次）。
 * - 規則跟上次不同、新出現認不出來的規則、PDF 改版：通知比爾（附在下一次速報後面）。
 * - 比爾手動補的規則（manual）重掃時保留。
 * 每檔的 profile 存在 profiles/{code}；速報快照另外存一份很小的 profileIndex（規則、RR），webhook 不必多讀。
 */
import { createHash } from 'node:crypto';
import { siblings, type Catalog } from '../core/report.js';
import { buildProfile, ruleChanged, type FundProfile } from '../core/profile.js';
import type { DistRuleKind } from '../core/dist-rule.js';
import type { BasicPage } from '../scraper/basic.js';
import type { ParsedProfilePdf } from '../scraper/profile-pdf.js';

export interface ProfileIndexEntry {
  rule?: string;
  kind?: DistRuleKind;
  rr?: string;
}

export interface ProfileDeps {
  fetchBasic(code: string): Promise<BasicPage | undefined>;
  fetchPdf(url: string): Promise<Uint8Array>;
  parsePdf(bytes: Uint8Array): Promise<ParsedProfilePdf | undefined>;
  getProfiles(codes: string[]): Promise<Record<string, FundProfile>>;
  saveProfiles(profiles: Record<string, FundProfile>, index: Record<string, ProfileIndexEntry>): Promise<void>;
  concurrency?: number;
}

/** 這個月還沒檢查過、或上次沒抓到的代號 */
export function profilesDue(codes: string[], prev: Record<string, FundProfile>, date: string): string[] {
  const month = date.slice(0, 7);
  return codes.filter((c) => !prev[c] || prev[c].checkedAt.slice(0, 7) !== month);
}

/** DMA001～117 的投資帳戶介紹短網址；帳戶頁讀不到連結時才用（DMA118 以後這個網址是 404） */
export const fallbackProfileUrl = (code: string) => `https://life.cardif.com.tw/${code.toLowerCase()}`;

export function indexOf(profiles: Record<string, FundProfile>): Record<string, ProfileIndexEntry> {
  return Object.fromEntries(
    Object.entries(profiles).map(([c, p]) => [
      c,
      JSON.parse(JSON.stringify({ rule: p.distRule, kind: p.distRuleKind, rr: p.rr })) as ProfileIndexEntry,
    ]),
  );
}

export async function updateProfiles(
  deps: ProfileDeps,
  catalog: Catalog,
  date: string,
  opts: { force?: boolean; log?: (m: string) => void } = {},
): Promise<{ updated: number; failed: string[]; notices: string[] }> {
  const log = opts.log ?? console.log;
  const codes = [...catalog.funds.keys()];
  const prev = await deps.getProfiles(codes);
  const due = opts.force ? codes : profilesDue(codes, prev, date);
  if (!due.length) return { updated: 0, failed: [], notices: [] };
  const heads = [...new Set(due.map((c) => siblings(catalog, c)[0]))];
  const next: Record<string, FundProfile> = {};
  const failed: string[] = [];
  const notices: string[] = [];
  const started = Date.now();

  const one = async (head: string) => {
    const group = siblings(catalog, head);
    const basic = await deps.fetchBasic(head).catch(() => undefined);
    const url = basic?.profileUrl ?? fallbackProfileUrl(head);
    let bytes: Uint8Array | undefined;
    try {
      bytes = await deps.fetchPdf(url);
    } catch (e) {
      log(`${head} 投資帳戶介紹 PDF 下載失敗：${(e as Error).message}`);
    }
    if (!bytes && !basic) return void failed.push(...group);
    const hash = bytes ? createHash('sha256').update(bytes).digest('hex') : undefined;
    const old = prev[head];
    // PDF 沒變、而且這組每個代號都已經有資料，才略過解析
    const same = !!hash && old?.pdfHash === hash && group.every((c) => prev[c]);
    const pdf = bytes && !same ? await deps.parsePdf(bytes).catch(() => undefined) : undefined;
    const basicFields = basic && { ...basic, fields: Object.fromEntries(Object.entries(basic.fields).filter(([k]) => k !== '標的代碼' && k !== '帳戶名稱')) };
    for (const code of group) {
      const before = prev[code];
      let p: FundProfile | undefined;
      if (same && before) {
        // PDF 沒變：只更新帳戶頁的資料與檢查日期
        p = { ...before, checkedAt: date, ...(basicFields ? { basic: basicFields.fields, ...(basicFields.rr ? { rr: basicFields.rr } : {}) } : {}) };
      } else {
        p = buildProfile(code, pdf, basicFields, { sourceUrl: bytes ? url : before?.sourceUrl, pdfHash: pdf ? hash : before?.pdfHash, checkedAt: date });
        if (p && !pdf && before) {
          // PDF 讀不到或解析失敗：保留上次的 PDF 內容，只換帳戶頁資料
          p = { ...before, ...p, fields: before.fields, notes: before.notes, distRule: before.distRule, distRuleKind: before.distRuleKind, pdfHash: before.pdfHash };
        }
      }
      if (!p) {
        failed.push(code);
        continue;
      }
      if (before?.manual) {
        p.distRule = before.distRule;
        p.distRuleKind = before.distRuleKind;
        p.manual = true;
      }
      if (pdf && before && !before.manual && ruleChanged(before, p)) {
        notices.push(`⚠️ ${code} 撥回基準日規則變了：「${before.distRule ?? '—'}」→「${p.distRule ?? '—'}」，請到官網確認。`);
      } else if (pdf && p.distRuleKind?.kind === 'unknown' && (!before || before.distRule !== p.distRule)) {
        notices.push(`⚠️ ${code} 撥回基準日規則認不出來：「${p.distRule ?? '—'}」。可以傳「基準日 ${code} 每月第一個資產評價日」手動補。`);
      }
      next[code] = p;
    }
    if (pdf && old?.pdfHash && old.pdfHash !== hash) notices.push(`📄 ${group.join('/')} 投資帳戶介紹 PDF 有更新，已重新解析。`);
    if (bytes && !same && !pdf) log(`${head} 投資帳戶介紹 PDF 解析失敗（${url}）`);
  };

  const queue = [...heads];
  await Promise.all(
    Array.from({ length: Math.min(deps.concurrency ?? 4, queue.length) }, async () => {
      for (let h = queue.shift(); h; h = queue.shift()) {
        try {
          await one(h);
        } catch (e) {
          log(`${h} 基本資料更新失敗：${(e as Error).message}`);
          failed.push(...siblings(catalog, h));
        }
      }
    }),
  );

  const merged = { ...prev, ...next };
  // 已下架的代號不放進 index
  const index = indexOf(Object.fromEntries(codes.filter((c) => merged[c]).map((c) => [c, merged[c]])));
  if (Object.keys(next).length) await deps.saveProfiles(next, index);
  log(`帳戶基本資料更新 ${Object.keys(next).length}/${due.length} 檔，失敗 ${failed.length} 檔，耗時 ${Math.round((Date.now() - started) / 1000)} 秒`);
  if (!Object.keys(next).length && failed.length) notices.push(`⚠️ 帳戶基本資料（投資帳戶介紹 PDF）這次都沒抓到（${failed.length} 檔），明天再試。`);
  return { updated: Object.keys(next).length, failed, notices };
}
