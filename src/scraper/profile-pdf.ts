/**
 * 投資帳戶介紹 PDF 解析（計畫 PR 10、SPEC §2.7、§3.10）。
 *
 * PDF 是一頁的兩欄表格：左欄是欄位名（字距拉開、常折成好幾行），右欄是值；表格下面是「註 N」。
 * 這裡不靠文字版面（pdftotext）而是用每個字串的座標：
 * - 「標的代碼」那一列的 DMA 代號定出值欄的起點；同一列有兩個代號在不同位置時（例如 DMA083 月撥現｜DMA084 累積），
 *   代表各代號的值可能分欄寫，其他列的值依 x 位置分到對應代號。
 * - 欄位名：左欄連續的幾行（行距小於字高的 1.5 倍）是同一個欄位。
 * - 值：落在欄位名上下範圍內的那幾行屬於該欄位；範圍外的行（例如投資策略比欄位名高出好幾行）跟著相鄰的值走。
 * - 註：左邊界以「註 N」開頭的行開始一個註；註裡有分欄的行（同一行兩段字中間空很大）就開始註底下的表格。
 * 解析不到的欄位不寫，也不猜。
 */

export interface PdfItem {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ProfileNote {
  text: string;
  tables?: { rows: string[][] }[];
}

export interface ParsedProfilePdf {
  title: string;
  /** 這份 PDF 涵蓋的代號，例如 ['DMA112', 'DMA113'] */
  codes: string[];
  /** 每個代號的欄位；key 是欄位名原文去掉空白與「（註 N）」，值保留原文 */
  fields: Record<string, Record<string, string>>;
  /** 每個代號、每個欄位引用的註號（來自欄位名與值） */
  refs: Record<string, Record<string, string[]>>;
  notes: Record<string, ProfileNote>;
}

// ── PDF 取字 ──

/** 用 pdfjs 取出每個字串的位置；多頁時把後面的頁往下接（y 減 10000），閱讀順序不變。 */
export async function extractPdfItems(data: Uint8Array): Promise<PdfItem[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { createRequire } = await import('node:module');
  const { dirname, join } = await import('node:path');
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const doc = await pdfjs.getDocument({
    data,
    cMapUrl: join(root, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: join(root, 'standard_fonts') + '/',
    useSystemFonts: false,
    verbosity: 0,
  }).promise;
  const items: PdfItem[] = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      for (const it of tc.items) {
        if (!('str' in it) || !it.str.trim()) continue;
        items.push({ str: it.str, x: it.transform[4], y: it.transform[5] - (p - 1) * 10000, w: it.width, h: it.height || Math.abs(it.transform[3]) });
      }
    }
  } finally {
    await doc.destroy();
  }
  return items;
}

// ── 小工具 ──

interface Line {
  y: number;
  items: PdfItem[];
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** 同一行（y 相差 2.5 以內）的字串歸成一行，由上到下、由左到右 */
function toLines(items: PdfItem[]): Line[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  for (const it of sorted) {
    const last = lines.at(-1);
    if (last && Math.abs(last.y - it.y) <= 2.5) last.items.push(it);
    else lines.push({ y: it.y, items: [it] });
  }
  for (const l of lines) l.items.sort((a, b) => a.x - b.x);
  return lines;
}

/** 一行裡的字串接起來；中間空得比半個字寬還多時補一個空白 */
function joinItems(items: PdfItem[]): string {
  let out = '';
  let end = -Infinity;
  for (const it of items) {
    if (out && it.x - end > Math.max(it.h, 6) * 0.5 && !/\s$/.test(out)) out += ' ';
    out += it.str;
    end = it.x + it.w;
  }
  return out.replace(/\s+/g, ' ').trim();
}

const right = (items: PdfItem[]) => Math.max(...items.map((i) => i.x + i.w));
const lineH = (items: PdfItem[]) => median(items.map((i) => i.h)) || 10;

/** 多行接成一段：上一行寫到接近右邊界、而且不是以句號或冒號結尾，就是同一句折行，直接接上；其他換行保留。 */
function joinRows(rows: { text: string; right: number }[], maxRight: number): string {
  let out = '';
  rows.forEach((r, i) => {
    if (i === 0) return void (out = r.text);
    const prev = rows[i - 1];
    const wrapped = prev.right >= maxRight - 15 && !/[。：:；;]$/.test(prev.text);
    out += wrapped ? r.text : `\n${r.text}`;
  });
  return out;
}

/** 欄位名：去掉全部空白，半形括號改全形 */
export const normLabel = (s: string) => s.replace(/\s+/g, '').replace(/\(/g, '（').replace(/\)/g, '）');

const REF_RE = /[（(]\s*註\s*([0-9０-９][0-9０-９\s、,，及和註/／]*)\s*[）)]/g;
const toAscii = (s: string) => s.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));

/** 「（註 2、8）」「（註2、註3）」「（註3/註4）」→ ['2', '8'] … */
export function noteRefs(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(REF_RE)) for (const n of toAscii(m[1]).split(/[^0-9]+/)) if (n && !out.includes(n)) out.push(n);
  return out;
}

const stripRefs = (label: string) => label.replace(REF_RE, '').replace(/[（(]\s*[）)]/g, '');

const NOTE_START = /^註\s*([0-9０-９]+|[一二三四五六七八九十]+)\s*[.．：:、]?\s*/;
const CN = '一二三四五六七八九';
/** 註號一律轉成阿拉伯數字：「註三」→ '3'、「註十二」→ '12' */
function noteNum(s: string): string {
  if (/^[0-9０-９]+$/.test(s)) return toAscii(s);
  if (s === '十') return '10';
  const [a, b] = s.split('十');
  if (b === undefined) return String(CN.indexOf(a) + 1);
  return String((a ? CN.indexOf(a) + 1 : 1) * 10 + (b ? CN.indexOf(b) + 1 : 0));
}

/** 依字串間的空白把一行切成幾段（空超過 1.5 個字寬就分段） */
function segments(items: PdfItem[]): PdfItem[][] {
  const segs: PdfItem[][] = [];
  for (const it of items) {
    const s = segs.at(-1);
    const last = s?.at(-1);
    if (s && last && it.x - (last.x + last.w) <= Math.max(it.h, 8) * 1.5) s.push(it);
    else segs.push([it]);
  }
  return segs;
}

// ── 主程式 ──

export function parseProfileItems(all: PdfItem[]): ParsedProfilePdf | undefined {
  const items = all.filter((i) => i.str.trim());
  const lines = toLines(items);
  // 標的代碼那一列：第一個有 DMA 代號的行
  const anchorIdx = lines.findIndex((l) => /DMA\d{3}/.test(l.items.map((i) => i.str).join('')));
  if (anchorIdx < 0) return undefined;
  const anchor = lines[anchorIdx];
  // 一個代號可能被切成好幾個字串（「DMA1」「27」），先依空白把同一列切成幾段再找代號
  // 欄位名最後一個字可能跟代號貼得很近被分在同一段，所以每段從第一個含「D」的字串算起
  const codeSegs = segments(anchor.items)
    .map((s) => s.slice(Math.max(0, s.findIndex((i) => i.str.includes('D')))))
    .filter((s) => /DMA\d{3}/.test(s.map((i) => i.str).join('')));
  if (!codeSegs.length) return undefined;
  let valueX = codeSegs[0][0].x - 8;
  // 值的分欄：同一列不同位置的代號各是一欄；同一段裡的多個代號（「DMA003（雙週撥現）、DMA004（轉投入）」）共用一欄
  let columns = codeSegs.map((s) => ({ x: s[0].x, codes: [...s.map((i) => i.str).join('').matchAll(/DMA\d{3}/g)].map((m) => m[0]) }));
  // 代號置中當表頭、值從更左邊寫起的版面（DMA118 以後：代號在 x≈216、437，值從 x≈153 開始寫）：
  // 值欄改從「標的代碼」欄位名的右邊算起，不然值的前半段會被當成欄位名（比爾 2026/12/17 回報）。
  // 分欄照舊（DMA124 月撥現｜DMA125 累積：累積那欄寫「無」），第一欄從值欄起點算；一段連續的字整段歸同一欄（見 byColumn）
  const labelItems = anchor.items.filter((i) => i.x + i.w <= codeSegs[0][0].x - 4);
  if (labelItems.length) {
    const labelRight = right(labelItems) + 4;
    const below = lines.slice(anchorIdx + 1, anchorIdx + 15);
    const leftOfCode = below.filter((l) => l.items.some((i) => i.x >= labelRight && i.x < valueX)).length;
    if (labelRight < valueX && leftOfCode >= 3) {
      valueX = labelRight;
      columns = columns.map((c, i) => (i === 0 ? { ...c, x: valueX } : c));
    }
  }
  const codes = columns.flatMap((c) => c.codes);
  const colOf = (x: number) => {
    let k = 0;
    columns.forEach((c, i) => {
      if (x >= c.x - 4) k = i;
    });
    return k;
  };

  const title = joinRows(
    lines.slice(0, anchorIdx).map((l) => ({ text: joinItems(l.items), right: right(l.items) })),
    Infinity,
  ).replace(/\n/g, '');

  // 註從哪一行開始：值欄左邊、以「註 N」開頭的第一行
  const noteIdx = lines.findIndex((l, i) => i > anchorIdx && l.items[0].x < valueX && NOTE_START.test(joinItems(l.items)));
  const body = lines.slice(anchorIdx, noteIdx < 0 ? undefined : noteIdx);

  // 欄位名分組
  type Group = { label: string; rows: { y: number; text: string }[]; top: number; bottom: number; h: number; values: { line: Line; items: PdfItem[] }[] };
  const groups: Group[] = [];
  const valueLines: { line: Line; items: PdfItem[]; group?: Group }[] = [];
  for (const l of body) {
    const lab = l.items.filter((i) => i.x < valueX);
    const val = l.items.filter((i) => i.x >= valueX);
    if (lab.length) {
      const h = lineH(lab);
      const g = groups.at(-1);
      if (g && g.bottom - l.y <= Math.max(g.h, h) * 1.5) {
        g.label += lab.map((i) => i.str).join('');
        g.rows.push({ y: l.y, text: lab.map((i) => i.str).join('') });
        g.bottom = l.y;
      } else {
        const text = lab.map((i) => i.str).join('');
        groups.push({ label: text, rows: [{ y: l.y, text }], top: l.y, bottom: l.y, h, values: [] });
      }
    }
    if (val.length) valueLines.push({ line: l, items: val });
  }
  if (!groups.length) return undefined;

  // 值歸到欄位：先看落在哪個欄位名的上下範圍內，範圍外的跟著相鄰、行距夠近的值走，最後才找最近的欄位名
  for (const v of valueLines) {
    v.group = groups.find((g) => v.line.y <= g.top + g.h && v.line.y >= g.bottom - g.h);
  }
  for (let changed = true; changed; ) {
    changed = false;
    valueLines.forEach((v, i) => {
      if (v.group) return;
      // 上下都有已歸位的值時，跟行距比較近的那一邊
      const near = [valueLines[i - 1], valueLines[i + 1]]
        .filter((n) => n?.group)
        .sort((a, b) => Math.abs(a.line.y - v.line.y) - Math.abs(b.line.y - v.line.y));
      for (const n of near) {
        if (n.group && Math.abs(n.line.y - v.line.y) <= lineH(v.items) * 1.9) {
          v.group = n.group;
          changed = true;
          return;
        }
      }
    });
  }
  for (const v of valueLines) {
    v.group ??= [...groups].sort((a, b) => dist(a, v.line.y) - dist(b, v.line.y))[0];
    v.group.values.push(v);
  }

  splitMerged(groups);

  const maxRight = new Map<number, number>();
  for (const v of valueLines) {
    for (const [k, its] of byColumn(v.items, colOf)) maxRight.set(k, Math.max(maxRight.get(k) ?? 0, right(its)));
  }

  const fields: Record<string, Record<string, string>> = Object.fromEntries(codes.map((c) => [c, {}]));
  const refs: Record<string, Record<string, string[]>> = Object.fromEntries(codes.map((c) => [c, {}]));
  for (const g of groups) {
    const rawLabel = normLabel(g.label);
    const key = stripRefs(rawLabel);
    if (!key || /^標的代碼$/.test(key)) continue;
    // 各欄各自接成一段
    const perCol = new Map<number, { text: string; right: number }[]>();
    for (const v of g.values) {
      for (const [k, its] of byColumn(v.items, colOf)) {
        if (!perCol.has(k)) perCol.set(k, []);
        perCol.get(k)!.push({ text: joinItems(its), right: right(its) });
      }
    }
    if (!perCol.size) continue;
    const text = new Map([...perCol].map(([k, rows]) => [k, joinRows(rows, maxRight.get(k) ?? 0)]));
    columns.forEach((col, k) => {
      // 只有第一欄有值：全部代號共用；某一欄有自己的值：用自己的
      const value = text.get(k) ?? (text.size === 1 ? text.get(0) : undefined) ?? text.get(0);
      if (value == null) return;
      for (const c of col.codes) {
        fields[c][key] = value;
        const r = [...noteRefs(rawLabel), ...noteRefs(value)].filter((n, i, a) => a.indexOf(n) === i);
        if (r.length) refs[c][key] = r;
      }
    });
  }

  const notes = noteIdx < 0 ? {} : parseNotes(lines.slice(noteIdx));
  return { title, codes, fields, refs, notes };
}

/**
 * 兩個欄位名行距太近被併成一組時（例如「提減（撥回）基準日或頻率」緊接「每單位資產提減（撥回）金額或年率」），
 * 看值：值分成上下兩段以上、中間空了將近兩行，就照每一行欄位名離哪一段值最近拆開。
 */
function splitMerged<G extends { label: string; rows: { y: number; text: string }[]; top: number; bottom: number; h: number; values: { line: Line; items: PdfItem[] }[] }>(groups: G[]) {
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    if (g.rows.length < 2 || g.values.length < 2) continue;
    const vals = [...g.values].sort((a, b) => b.line.y - a.line.y);
    const clusters: (typeof vals)[] = [];
    for (const v of vals) {
      const c = clusters.at(-1);
      if (c && c.at(-1)!.line.y - v.line.y <= lineH(v.items) * 1.9) c.push(v);
      else clusters.push([v]);
    }
    if (clusters.length < 2) continue;
    const center = (c: typeof vals) => (c[0].line.y + c.at(-1)!.line.y) / 2;
    const owner = g.rows.map((r) => clusters.reduce((best, c, i) => (Math.abs(center(c) - r.y) < Math.abs(center(clusters[best]) - r.y) ? i : best), 0));
    // 每一段值都要分到至少一行欄位名，而且由上到下不能交錯
    if (new Set(owner).size !== clusters.length || owner.some((o, i) => i > 0 && o < owner[i - 1])) continue;
    const parts = clusters.map((c, ci) => {
      const rows = g.rows.filter((_, ri) => owner[ri] === ci);
      return { ...g, label: rows.map((r) => r.text).join(''), rows, top: rows[0].y, bottom: rows.at(-1)!.y, values: c };
    });
    groups.splice(gi, 1, ...parts);
    gi += parts.length - 1;
  }
}

const dist = (g: { top: number; bottom: number }, y: number) => (y > g.top ? y - g.top : y < g.bottom ? g.bottom - y : 0);

/** 一行的值分到各欄：連續的一段字（中間沒有大空白）整段跟著段首的位置走，寫過下一個代號的位置也不切開 */
function byColumn(items: PdfItem[], colOf: (x: number) => number): Map<number, PdfItem[]> {
  const m = new Map<number, PdfItem[]>();
  for (const seg of segments(items)) {
    const k = colOf(seg[0].x);
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(...seg);
  }
  return m;
}

/** 註：每個「註 N」到下一個註之間；左邊界出現不是註的行（例如「＊以上僅供…」「每月資產撥回範例」）就結束。 */
function parseNotes(lines: Line[]): Record<string, ProfileNote> {
  const noteX = lines[0].items[0].x;
  const blocks: { num: string; lines: Line[] }[] = [];
  for (const l of lines) {
    const text = joinItems(l.items);
    const m = NOTE_START.exec(text);
    if (m && Math.abs(l.items[0].x - noteX) <= 4) {
      blocks.push({ num: noteNum(m[1]), lines: [l] });
      continue;
    }
    if (Math.abs(l.items[0].x - noteX) <= 3 || /^[＊*]/.test(text)) break;
    blocks.at(-1)?.lines.push(l);
  }
  const out: Record<string, ProfileNote> = {};
  for (const b of blocks) {
    // 第一行有大段空白（分欄）的地方開始是表格
    const tableAt = b.lines.findIndex((l, i) => i > 0 && hasGap(l.items));
    const para = tableAt < 0 ? b.lines : b.lines.slice(0, tableAt);
    const maxRight = Math.max(...para.map((l) => right(l.items)));
    const rows = para.map((l, i) => {
      const t = joinItems(l.items);
      return { text: i === 0 ? t.replace(NOTE_START, '') : t, right: right(l.items) };
    });
    const note: ProfileNote = { text: joinRows(rows, maxRight) };
    if (tableAt >= 0) {
      const table = buildTable(b.lines.slice(tableAt));
      if (table.length) note.tables = [{ rows: table }];
    }
    // 同一個註號出現兩次（PDF 編號錯），保留第一個
    out[b.num] ??= note;
  }
  return out;
}

function hasGap(items: PdfItem[]): boolean {
  for (let i = 1; i < items.length; i++) {
    if (items[i].x - (items[i - 1].x + items[i - 1].w) > Math.max(items[i].h, 8) * 3) return true;
  }
  return false;
}

/**
 * 註底下的表格：先把上下相鄰、左右重疊的字串併成格子（一格可以好幾行），再把上下範圍重疊的格子排成同一列。
 * 格子裡的文字照原文接起來，不改寫。
 */
function buildTable(lines: Line[]): string[][] {
  type Cell = { x0: number; x1: number; top: number; bottom: number; h: number; rows: { text: string; right: number }[] };
  const cells: Cell[] = [];
  for (const l of lines) {
    const segs = segments(l.items);
    for (const s of segs) {
      const x0 = s[0].x;
      const x1 = right(s);
      const h = lineH(s);
      const c = cells.find((c) => c.x0 < x1 && x0 < c.x1 && c.bottom - l.y <= Math.min(c.h, h) * 1.45 && c.bottom > l.y);
      if (c) {
        c.rows.push({ text: joinItems(s), right: x1 });
        c.bottom = l.y;
        c.x0 = Math.min(c.x0, x0);
        c.x1 = Math.max(c.x1, x1);
      } else cells.push({ x0, x1, top: l.y, bottom: l.y, h, rows: [{ text: joinItems(s), right: x1 }] });
    }
  }
  const rows: Cell[][] = [];
  for (const c of [...cells].sort((a, b) => b.top - a.top)) {
    const r = rows.find((r) => r.some((o) => c.top >= o.bottom - o.h * 0.5 && c.bottom - c.h * 0.5 <= o.top));
    if (r) r.push(c);
    else rows.push([c]);
  }
  return rows.map((r) => r.sort((a, b) => a.x0 - b.x0).map((c) => joinRows(c.rows, Math.max(...c.rows.map((x) => x.right)))));
}
