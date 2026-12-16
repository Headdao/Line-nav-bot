/**
 * profiles/{code}（SPEC §2.7）：每檔的帳戶基本資料、撥回基準日規則、引用的註。
 * 來源：投資帳戶介紹 PDF（欄位、註、基準日規則）+ 帳戶基本資料頁 mcp01（RR、受託投信、成立日期等）。
 */
import { classifyRule, ruleLabel, ruleSentence, type DistRuleKind } from './dist-rule.js';
import type { ParsedProfilePdf } from '../scraper/profile-pdf.js';
import type { BasicPage } from '../scraper/basic.js';

export interface ProfileNoteView {
  text: string;
  tables?: { rows: string[][] }[];
  /** 引用這個註的欄位名，依 PDF 上的順序 */
  refBy: string[];
}

export interface FundProfile {
  /** 投資帳戶介紹 PDF 的欄位（欄位名 → 原文），依 PDF 上的順序 */
  fields: Record<string, string>;
  /** 欄位引用的註；沒被引用的通用註不存 */
  notes?: Record<string, ProfileNoteView>;
  /** 撥回基準日規則原文（給人看） */
  distRule?: string;
  distRuleKind?: DistRuleKind;
  /** 比爾用「基準日 DMA118 …」手動補的規則；之後重掃 PDF 不覆寫 */
  manual?: boolean;
  /** 帳戶基本資料頁的欄位 */
  basic?: Record<string, string>;
  rr?: string;
  title?: string;
  sourceUrl?: string;
  pdfHash?: string;
  /** 最後一次成功讀到 PDF（或確認沒變）的日期 YYYY-MM-DD；空字串 = 還沒讀到，排程每天會再試 */
  checkedAt: string;
}

/** Firestore 不收巢狀陣列：表格存成 { cells: string[] }[]，讀回來再轉回 string[][] */
export interface StoredTable {
  rows: { cells: string[] }[];
}

const BASE_KEY = /基準日/;

/** 一份 PDF 解析結果 → 某個代號的 profile。PDF 沒列這個代號時回 undefined。 */
export function buildProfile(
  code: string,
  pdf: ParsedProfilePdf | undefined,
  basic: BasicPage | undefined,
  meta: { sourceUrl?: string; pdfHash?: string; checkedAt: string },
): FundProfile | undefined {
  const fields = pdf?.fields[code];
  if (!fields && !basic) return undefined;
  const out: FundProfile = { fields: fields ?? {}, checkedAt: meta.checkedAt };
  if (pdf?.title) out.title = pdf.title;
  if (meta.sourceUrl) out.sourceUrl = meta.sourceUrl;
  if (meta.pdfHash) out.pdfHash = meta.pdfHash;
  if (basic) {
    out.basic = basic.fields;
    if (basic.rr) out.rr = basic.rr;
  }
  // RR 以帳戶頁 mcp01 為準；帳戶頁沒有時才用 PDF 的風險等級
  const pdfRR = /RR\s*(\d)/.exec(fields?.['風險等級'] ?? fields?.['風險收益等級'] ?? '')?.[1];
  if (pdfRR) out.rr ??= `RR${pdfRR}`;

  if (pdf && fields) {
    const refs = pdf.refs[code] ?? {};
    const notes: Record<string, ProfileNoteView> = {};
    for (const [key, nums] of Object.entries(refs)) {
      for (const n of nums) {
        const note = pdf.notes[n];
        if (!note) continue;
        notes[n] ??= { text: note.text, ...(note.tables ? { tables: note.tables } : {}), refBy: [] };
        notes[n].refBy.push(key);
      }
    }
    if (Object.keys(notes).length) out.notes = notes;

    const baseKey = Object.keys(fields).find((k) => BASE_KEY.test(k));
    if (baseKey) {
      const value = fields[baseKey];
      let kind = classifyRule(value);
      let rule = ruleLabel(value.replace(/[（(]\s*註[^）)]*[）)]/g, ''));
      // 欄位只寫「有（註 3）」：基準日規則寫在註裡
      if (kind.kind === 'unknown') {
        for (const n of refs[baseKey] ?? []) {
          const s = pdf.notes[n] && ruleSentence(pdf.notes[n].text);
          if (s && classifyRule(s).kind !== 'unknown') {
            kind = classifyRule(s);
            rule = ruleLabel(s.replace(/^基準日[為：:]\s*/, ''));
            break;
          }
        }
      }
      out.distRule = rule;
      out.distRuleKind = kind;
    }
  }
  return out;
}

/** 存進 Firestore 前：表格的 string[][] 轉成 { cells }[] */
export function toStored(p: FundProfile): Record<string, unknown> {
  const notes = p.notes
    ? Object.fromEntries(
        Object.entries(p.notes).map(([k, n]) => [k, { ...n, ...(n.tables ? { tables: n.tables.map((t) => ({ rows: t.rows.map((cells) => ({ cells })) })) } : {}) }]),
      )
    : undefined;
  return JSON.parse(JSON.stringify({ ...p, ...(notes ? { notes } : {}) }));
}

/** 從 Firestore 讀出來：{ cells }[] 轉回 string[][] */
export function fromStored(raw: Record<string, unknown> | undefined): FundProfile | undefined {
  if (!raw) return undefined;
  const p = { ...raw, fields: (raw.fields as Record<string, string> | undefined) ?? {}, checkedAt: (raw.checkedAt as string | undefined) ?? '' } as unknown as FundProfile;
  if (p.notes) {
    p.notes = Object.fromEntries(
      Object.entries(p.notes).map(([k, n]) => [
        k,
        n.tables ? { ...n, tables: (n.tables as unknown as StoredTable[]).map((t) => ({ rows: t.rows.map((r) => r.cells) })) } : n,
      ]),
    );
  }
  return p;
}

/** 兩份規則是否不同（重掃 PDF 後用來通知比爾） */
export function ruleChanged(a: FundProfile | undefined, b: FundProfile): boolean {
  if (!a || a.manual) return false;
  return (a.distRule ?? '') !== (b.distRule ?? '') || JSON.stringify(a.distRuleKind ?? null) !== JSON.stringify(b.distRuleKind ?? null);
}
