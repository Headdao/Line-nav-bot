/**
 * 帳戶月報 PDF 解析（計畫 PR 11）。
 *
 * 月報由各投信自己排版，沒有共同格式。2026/11 實測聚焦 8 檔有 5 種版面：貝萊德、台新、復華、安聯、富達；
 * 2026/12/17 加中國信託、施羅德（比爾）。中國信託的資產配置是圖片，讀不到文字，標 allocationInImage。
 * - 共同的部分（標題、投信、資料日期、帳戶基本資料、績效表）用「欄位名 + 右邊的值」與「表頭對欄」的通用做法。
 * - 資產配置、前五大、撥回紀錄的位置各家不同，依投信各寫一段。
 * 認不出的投信只取共同部分；配置讀不到時排程會通知比爾，不猜。
 * 數字都讀第 1 頁；只有撥回組成表（收益／本金比例）在第 2 頁以後，另外讀（capitalTable）。
 */
import type { MonthlyReport } from '../core/monthly.js';
import type { PdfItem } from './profile-pdf.js';

interface Tok {
  str: string;
  x: number;
  /** 右端 */
  r: number;
  y: number;
}

interface Line {
  y: number;
  toks: Tok[];
  text: string;
}

const PCT = /^[-−]?\d+(?:\.\d+)?%$/;
const NUM = /^[-−]?\d+(?:\.\d+)?%?$/;

/** 字串依空白拆成 token，x 依字數比例估計 */
function tokens(items: PdfItem[]): Tok[] {
  const out: Tok[] = [];
  for (const it of items) {
    const parts = it.str.split(/(\s+)/);
    const per = it.w / Math.max(1, it.str.length);
    let i = 0;
    for (const p of parts) {
      if (p.trim()) out.push({ str: p, x: it.x + i * per, r: it.x + (i + p.length) * per, y: it.y });
      i += p.length;
    }
  }
  return out;
}

/** 第 1 頁（rest：第 2 頁以後）的字串依 y 歸行（相差 2.5 以內同一行），由上到下 */
function toLines(items: PdfItem[], rest = false): Line[] {
  const toks = tokens(items.filter((i) => (rest ? i.y <= 0 : i.y > 0))).sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  for (const t of toks) {
    const last = lines.at(-1);
    if (last && Math.abs(last.y - t.y) <= 2.5) last.toks.push(t);
    else lines.push({ y: t.y, toks: [t], text: '' });
  }
  for (const l of lines) {
    l.toks.sort((a, b) => a.x - b.x);
    l.toks = mergeSigns(l.toks);
    l.text = l.toks.map((t) => t.str).join(' ');
  }
  return lines;
}

/** 「-」跟後面的數字分成兩個字串時接回去（富達：「- 3.54」） */
function mergeSigns(toks: Tok[]): Tok[] {
  const out: Tok[] = [];
  for (const t of toks) {
    const prev = out.at(-1);
    if (prev && /^[-−]$/.test(prev.str) && /^\d/.test(t.str) && t.x - prev.r < 6) {
      out[out.length - 1] = { ...prev, str: '-' + t.str, r: t.r };
    } else out.push(t);
  }
  return out;
}

const compact = (s: string) => s.replace(/\s+/g, '');
const num = (s: string) => Number(s.replace(/[−]/g, '-').replace(/[%,$]/g, ''));

/** 同一行裡從第 i 個 token 往右接：第一個值要在 maxFirst 以內，之後每段間隔 30 以內 */
function valueAfter(line: Line, i: number, maxFirst = 170): string | undefined {
  const label = line.toks[i];
  // 欄位名後面直接接冒號與值（「帳戶規模：97,293,750.83」被拆成同一個字串的情況）
  const inline = label.str.replace(/^[^：:]*[：:]/, '');
  const parts: string[] = inline && inline !== label.str ? [inline] : [];
  let end = label.r;
  for (const t of line.toks.slice(i + 1)) {
    const gap = t.x - end;
    if (!parts.length ? gap > maxFirst : gap > 30) break;
    parts.push(t.str);
    end = t.r;
  }
  const v = parts.join(' ').trim();
  return v || undefined;
}

/** 第 i 個字串開始的欄位名；被拆開的括號段一起併進來（「年化標準差」「(1」「年」「)」） */
function labelAt(l: Line, i: number): { label: string; j: number } {
  let j = i;
  let label = l.toks[i].str;
  const open = () => (label.match(/[(（]/g)?.length ?? 0) > (label.match(/[)）]/g)?.length ?? 0);
  while (j + 1 < l.toks.length && (/^[(（]/.test(l.toks[j + 1].str) || open()) && l.toks[j + 1].x - l.toks[j].r < 4) label += l.toks[++j].str;
  return { label, j };
}

/**
 * 找欄位名（整個 token 符合，可帶冒號），回傳它右邊的值。
 * 值不合 ok 時（例如同一行撞到圖表刻度），改收欄位名上下 8 點內、緊接在右邊的字（台新「投資標的」的值分兩行寫在欄位名上下）。
 */
function field(lines: Line[], re: RegExp, maxFirst?: number, ok: (v: string) => boolean = () => true): string | undefined {
  for (const l of lines) {
    for (let i = 0; i < l.toks.length; i++) {
      const { label, j } = labelAt(l, i);
      if (!re.test(label.replace(/[：:].*$/, ''))) continue;
      const v = valueAfter(l, j, maxFirst) ?? (/[：:]./.test(label) ? label.replace(/^[^：:]*[：:]/, '') : undefined);
      if (v && ok(v)) return v;
      const end = l.toks[j].r;
      const near = lines
        .filter((o) => o !== l && Math.abs(o.y - l.y) <= 8)
        .map((o) => o.toks.filter((t) => t.x > end && t.x - end < 60).map((t) => t.str).join(''))
        .filter(Boolean)
        .join('');
      if (near && ok(near)) return near;
    }
  }
  return undefined;
}

// ── 共同欄位 ──

const DATE_RES: RegExp[] = [
  /資料(?:截至|日期|截止日期)[:：]?(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})/,
  /投資帳戶月報(\d{4})\/(\d{1,2})\/(\d{1,2})/,
  /投資經理人報告[／/](\d{4})年(\d{1,2})月(\d{1,2})日/,
];

function reportDate(flat: string): string | undefined {
  for (const re of DATE_RES) {
    const m = re.exec(flat);
    if (m) return `${m[1]}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}`;
  }
  return undefined;
}

export type House = '貝萊德' | '台新' | '復華' | '安聯' | '富達' | '中國信託' | '施羅德';
const HOUSES: House[] = ['貝萊德', '台新', '復華', '安聯', '富達', '中國信託', '施羅德'];

// ── 績效表：找有期間欄名的表頭，值依 x 對到最近的欄 ──

const PERIODS: [RegExp, string][] = [
  [/^(3個月|三個月)$/, '3個月'],
  [/^(6個月|六個月)$/, '6個月'],
  [/^(今年至今|今年以來|年初至今|今年迄今)$/, '今年以來'],
  [/^(1年|1年期|一年)$/, '1年'],
  [/^(2年|2年期|二年)$/, '2年'],
  [/^(3年|3年期|三年)$/, '3年'],
  [/^(5年|5年期|五年)$/, '5年'],
  [/^(成立以來|成立迄今|成立至今|自成立日)$/, '成立以來'],
];
const periodOf = (s: string) => PERIODS.find(([re]) => re.test(s))?.[1];

/** 一行裡相鄰（間隔 6 以內）的字串併成一格；已經是期間名的格不再往後併 */
function cellsOf(toks: Tok[]): { str: string; x: number; r: number }[] {
  const cells: { str: string; x: number; r: number }[] = [];
  for (const t of toks) {
    const last = cells.at(-1);
    if (last && t.x - last.r < 6 && !periodOf(last.str)) {
      last.str += t.str;
      last.r = t.r;
    } else cells.push({ str: t.str, x: t.x, r: t.r });
  }
  return cells;
}

/**
 * 表頭：認得的期間欄名 ≥ 4 個才算。
 * 安聯的「年初／至今」「成立／至今」上下分兩行、夾著主表頭行：上下 8 點內同一 x 的字由上往下接起來再認一次。
 */
function perfHeader(lines: Line[], idx: number): { name: string; x: number }[] | undefined {
  const line = lines[idx];
  const cols = cellsOf(line.toks)
    .map((c) => ({ name: periodOf(c.str), x: (c.x + c.r) / 2 }))
    .filter((c): c is { name: string; x: number } => !!c.name);
  if (cols.length < 3) return undefined;
  const near = lines.filter((o) => o !== line && Math.abs(o.y - line.y) <= 10).sort((a, b) => b.y - a.y);
  const left = Math.min(...cols.map((c) => c.x)) - 40;
  const extra = new Map<number, string>();
  for (const o of near) {
    for (const c of cellsOf(o.toks.filter((t) => t.x >= left))) {
      const key = [...extra.keys()].find((k) => Math.abs(k - c.x) < 8) ?? c.x;
      extra.set(key, (extra.get(key) ?? '') + c.str);
    }
  }
  for (const [x, str] of extra) {
    const name = periodOf(str);
    if (name && !cols.some((c) => c.name === name || Math.abs(c.x - x) < 10)) cols.push({ name, x: x + 10 });
  }
  cols.sort((a, b) => a.x - b.x);
  return cols.length >= 4 ? cols : undefined;
}

type PerfKind = 'withDist' | 'exDist' | 'vol' | 'total';

function rowKind(label: string): PerfKind | undefined {
  const s = compact(label);
  // 「不含撥回」要先於「含撥回」判斷
  if (/年化波動|年化標準差/.test(s)) return 'vol';
  if (/不含撥回|撥回後績效|淨值變化|扣除資產撥回|不含資產撥回|不含提解/.test(s)) return 'exDist';
  if (/含撥回|撥回前績效|總回報|加回資產撥回|含資產撥回|提解計入/.test(s)) return 'withDist';
  if (/^報酬率/.test(s)) return 'exDist';
  // 累積型只有一列（復華「帳戶績效」）：沒有撥回，含與不含相同
  if (/^帳戶績效$/.test(s)) return 'total';
  return undefined;
}

/**
 * 績效表：{ withDist, exDist, vol } 各期間的數字（%）。
 * 一份月報可能有好幾張表（施羅德：成立至今～6個月一張、1～5年一張）：每張都讀，同一列同一期間先讀到的為準。
 */
function perfTable(lines: Line[]): Partial<Record<PerfKind, Record<string, string>>> {
  const out: Partial<Record<PerfKind, Record<string, string>>> = {};
  for (let hi = 0; hi < lines.length; hi++) {
    const header = perfHeader(lines, hi);
    if (!header) continue;
    readPerfRows(lines, hi, header, out);
  }
  return out;
}

function readPerfRows(lines: Line[], hi: number, header: { name: string; x: number }[], out: Partial<Record<PerfKind, Record<string, string>>>) {
  const minX = Math.min(...header.map((h) => h.x)) - 25;
  const colW = (Math.max(...header.map((h) => h.x)) - Math.min(...header.map((h) => h.x))) / Math.max(1, header.length - 1);
  const done = new Set<PerfKind>();
  for (const l of lines.slice(hi + 1, hi + 16)) {
    // 中國信託的年化波動列離表頭約 75 點
    if (l.y < lines[hi].y - 90) break;
    // 下一張表的表頭：這張到此為止
    if (perfHeader(lines, lines.indexOf(l))) break;
    const vals = l.toks.filter((t) => t.x >= minX && (NUM.test(t.str) || /^(--|-|N\/A)$/.test(t.str)));
    if (vals.length < 3) continue;
    // 列名：同一行值左邊的字，沒有就找上下 8 以內、在表左邊的字；列名分兩行（中國信託「不含」「資產撥回」）時接起來
    let label = l.toks.filter((t) => t.r <= vals[0].x && t.x > vals[0].x - 130).map((t) => t.str).join('');
    if (!rowKind(label)) {
      const pieces = lines
        .filter((o) => o !== l && Math.abs(o.y - l.y) <= 8)
        .sort((a, b) => b.y - a.y)
        .map((o) => o.toks.filter((t) => t.r <= minX + 5 && t.x < vals[0].x && t.x > minX - 130).map((t) => t.str).join(''))
        .filter(Boolean);
      label = pieces.filter((p) => rowKind(p)).sort((a, b) => a.length - b.length)[0] ?? (rowKind(pieces.join('')) ? pieces.join('') : label);
    }
    const kind = rowKind(label);
    if (!kind || done.has(kind)) continue;
    done.add(kind);
    const row = (out[kind] ??= {});
    for (const v of vals) {
      if (!NUM.test(v.str)) continue;
      const cx = (v.x + v.r) / 2;
      const col = header.reduce((a, b) => (Math.abs(b.x - cx) < Math.abs(a.x - cx) ? b : a));
      if (Math.abs(col.x - cx) <= colW * 0.6 && row[col.name] == null) row[col.name] = v.str.replace('−', '-').replace(/%$/, '');
    }
    if (!Object.keys(row).length) delete out[kind];
  }
}

// ── 區塊：某個標題下方、某個 x 範圍內的「名稱 + 百分比」 ──

interface Area {
  xMin: number;
  xMax: number;
  /** 最多往下幾點 */
  height?: number;
  /** 碰到這行就停 */
  stop?: RegExp;
}

/** 從標題（第一個符合 re 的字）往下，收集名稱與百分比。百分比跟名稱不在同一行時（差 4 以內）配對 */
function pctPairs(lines: Line[], re: RegExp, area: Area): { name: string; pct: number }[] {
  const start = lines.find((l) => l.toks.some((t) => re.test(compact(t.str)) && t.x >= area.xMin - 5 && t.x < area.xMax));
  if (!start) return [];
  const rows = lines.filter((l) => l.y < start.y && l.y > start.y - (area.height ?? 220));
  const names: { y: number; name: string }[] = [];
  const pcts: { y: number; pct: number; used?: boolean }[] = [];
  for (const l of rows) {
    const toks = l.toks.filter((t) => t.x >= area.xMin - 5 && t.x < area.xMax);
    if (area.stop && area.stop.test(compact(toks.map((t) => t.str).join('')))) break;
    const ps = toks.filter((t) => PCT.test(t.str) || (/^\d+(\.\d+)?$/.test(t.str) && t.x > area.xMin + 150));
    const nameToks = toks.filter((t) => !ps.includes(t) && !/^[\d.]+%?$/.test(t.str));
    const name = nameToks.map((t) => t.str).join(' ').replace(/^\d+\.\s*/, '').trim();
    if (name) names.push({ y: l.y, name });
    if (ps.length) pcts.push({ y: l.y, pct: num(ps[0].str) });
  }
  const out: { name: string; pct: number }[] = [];
  for (const n of names) {
    const p = pcts.filter((x) => !x.used && Math.abs(x.y - n.y) <= 4).sort((a, b) => Math.abs(a.y - n.y) - Math.abs(b.y - n.y))[0];
    if (!p) continue;
    p.used = true;
    out.push({ name: n.name, pct: p.pct });
  }
  return out;
}

/** 名稱折行（富達：「富達基金－世界基金 (Y 股累計美」+「元 )」）：沒有百分比的下一行接到上一筆 */
function holdingsWithWrap(lines: Line[], re: RegExp, area: Area): { name: string; pct: number }[] {
  const start = lines.find((l) => l.toks.some((t) => re.test(compact(t.str)) && t.x >= area.xMin - 5 && t.x < area.xMax));
  if (!start) return [];
  const out: { name: string; pct: number }[] = [];
  for (const l of lines.filter((x) => x.y < start.y && x.y > start.y - (area.height ?? 120))) {
    const toks = l.toks.filter((t) => t.x >= area.xMin - 5 && t.x < area.xMax);
    if (!toks.length) continue;
    if (area.stop && area.stop.test(compact(toks.map((t) => t.str).join('')))) break;
    const p = toks.find((t) => PCT.test(t.str));
    const name = toks
      .filter((t) => t !== p)
      .map((t) => t.str)
      .join(' ')
      .replace(/^\d+\.\s*/, '')
      .trim();
    if (/^(產品名稱|基金名稱|比重|%)/.test(compact(name)) && !p) continue;
    if (p) out.push({ name, pct: num(p.str) });
    else if (out.length && name) out[out.length - 1].name = `${out[out.length - 1].name}${name}`;
  }
  return out.map((h) => ({ ...h, name: h.name.replace(/\s*([()（）])\s*/g, '$1').replace(/\s+/g, ' ').trim() }));
}

// ── 各投信的資產配置、前五大、撥回紀錄 ──

interface HouseParts {
  allocation: { name: string; pct: number }[];
  allocationFromChart?: boolean;
  /** 配置只有圖片、沒有文字（中國信託）：讀不到不算版面改了 */
  allocationInImage?: boolean;
  holdings: { name: string; pct: number }[];
  dists: MonthlyReport['dists'];
}

/** 貝萊德：配置是圓餅圖，圖例依比重由大到小排列，數字散在圖上 → 數字由大到小對圖例（allocationFromChart） */
function blackrock(lines: Line[]): HouseParts {
  const head = lines.find((l) => l.toks.some((t) => t.str === '資產組合'));
  const allocation: { name: string; pct: number }[] = [];
  let fromChart = false;
  if (head) {
    const area = lines.filter((l) => l.y < head.y && l.y > head.y - 160);
    // 圖例一行一項；名稱裡有空白被拆成多段時接回去
    const legend = area.map((l) => l.toks.filter((t) => t.x > 480 && !PCT.test(t.str)).map((t) => t.str).join(' ')).filter(Boolean);
    const vals = area.flatMap((l) => l.toks.filter((t) => t.x >= 340 && t.x < 480 && PCT.test(t.str)).map((t) => num(t.str)));
    if (legend.length && legend.length === vals.length) {
      vals.sort((a, b) => b - a);
      legend.forEach((name, i) => allocation.push({ name, pct: vals[i] }));
      fromChart = true;
    }
  }
  const holdings = holdingsWithWrap(lines, /^前五大持股$/, { xMin: 30, xMax: 340, height: 110, stop: /淨值走勢/ });
  // 資產撥回組成表：2026/11 $0.10240 0% 100%
  const dists: MonthlyReport['dists'] = [];
  for (const l of lines) {
    const t = l.toks.filter((x) => x.x < 340);
    if (t.length >= 4 && /^\d{4}\/\d{2}$/.test(t[0].str) && /^\$?[\d.]+$/.test(t[1].str) && PCT.test(t[2].str) && PCT.test(t[3].str)) {
      dists.push({ month: t[0].str, amount: t[1].str.replace('$', ''), profitPct: num(t[2].str), principalPct: num(t[3].str) });
    }
  }
  return { allocation, allocationFromChart: fromChart, holdings, dists };
}

/** 台新：左下「前五大配置」，右下「投資配置分佈」（類型＋比重，比重有時落在下一行） */
function taishin(lines: Line[]): HouseParts {
  return {
    allocation: pctPairs(lines, /^投資配置分佈$/, { xMin: 340, xMax: 600, height: 170, stop: /經理人評論/ }).filter((a) => a.name !== '類型'),
    holdings: holdingsWithWrap(lines, /^前五大配置$/, { xMin: 20, xMax: 330, height: 130, stop: /經理人評論/ }),
    dists: [],
  };
}

/** 復華：左欄「投資組合」，右欄「前五大持股」（比重是不帶 % 的數字） */
function fuhwa(lines: Line[]): HouseParts {
  const start = lines.find((l) => l.toks.some((t) => compact(t.str) === '前五大持股'));
  const holdings: { name: string; pct: number }[] = [];
  if (start) {
    for (const l of lines.filter((x) => x.y < start.y && x.y > start.y - 80)) {
      const toks = l.toks.filter((t) => t.x >= 260);
      const last = toks.at(-1);
      if (!last || !/^\d+(\.\d+)?$/.test(last.str) || last.x < 480) continue;
      holdings.push({ name: toks.slice(0, -1).map((t) => t.str).join(' ').replace(/\s+/g, ' ').trim(), pct: num(last.str) });
    }
  }
  return {
    allocation: pctPairs(lines, /^投資組合$/, { xMin: 20, xMax: 260, height: 110, stop: /經理人評論/ }),
    holdings,
    dists: [],
  };
}

/** 安聯：「帳戶資產配置」表，取本月那一欄，略過小計；「帳戶前五大投資標的」名稱與比重可能分兩行 */
function allianz(lines: Line[]): HouseParts {
  const head = lines.find((l) => l.toks.some((t) => t.str === '資產配置') && l.toks.some((t) => /^\d{4}\/\d{2}$/.test(t.str)));
  const allocation: { name: string; pct: number }[] = [];
  if (head) {
    const cur = head.toks.find((t) => /^\d{4}\/\d{2}$/.test(t.str))!;
    for (const l of lines.filter((x) => x.y < head.y && x.y > head.y - 200)) {
      if (/合計|總計/.test(l.text)) continue;
      const name = l.toks.filter((t) => t.x >= 315 && t.x < 420 && !PCT.test(t.str)).map((t) => t.str).join('');
      const v = l.toks.find((t) => PCT.test(t.str) && Math.abs(t.x - cur.x) < 20);
      if (name && v) allocation.push({ name, pct: num(v.str) });
    }
  }
  const holdings = pairsLoose(lines, /^帳戶前五大投資標的$/, 235, 120);
  // 上次撥回及基準日：0.044375 台幣 (2026/11/16)
  const dists: MonthlyReport['dists'] = [];
  const li = lines.findIndex((l) => l.text.includes('上次撥回及基準日'));
  if (li >= 0) {
    const near = lines.filter((l) => Math.abs(l.y - lines[li].y) <= 10).map((l) => l.toks.filter((t) => t.x < 230).map((t) => t.str).join(' '));
    const amount = near.map((s) => /([\d.]+)\s*(台幣|美元)/.exec(s)?.[1]).find(Boolean);
    const date = near.map((s) => /\((\d{4})\/(\d{1,2})\/\d{1,2}\)/.exec(s)).find(Boolean);
    if (amount && date) dists.push({ month: `${date[1]}/${date[2].padStart(2, '0')}`, amount });
  }
  return { allocation, holdings, dists };
}

/** 名稱在一行、比重在下一行也接受（安聯前五大） */
function pairsLoose(lines: Line[], re: RegExp, xMin: number, height: number): { name: string; pct: number }[] {
  const start = lines.find((l) => l.toks.some((t) => re.test(compact(t.str))));
  if (!start) return [];
  const rows = lines.filter((l) => l.y < start.y && l.y > start.y - height).map((l) => l.toks.filter((t) => t.x >= xMin));
  const out: { name: string; pct: number }[] = [];
  let pending = '';
  for (const toks of rows) {
    if (!toks.length) continue;
    const p = toks.find((t) => PCT.test(t.str));
    const name = toks.filter((t) => t !== p).map((t) => t.str).join(' ').trim();
    if (name) pending = name;
    if (p && pending) {
      out.push({ name: pending, pct: num(p.str) });
      pending = '';
    }
  }
  return out;
}

/** 富達：左欄「資產配置分佈」（大類 x≈21、細項 x≈85，取細項；沒有細項的大類照收），撥回紀錄是橫向表 */
function fidelity(lines: Line[]): HouseParts {
  const head = lines.find((l) => l.toks.some((t) => compact(t.str) === '資產配置分佈'));
  const allocation: { name: string; pct: number }[] = [];
  if (head) {
    const rows = lines
      .filter((l) => l.y < head.y && l.y > head.y - 200)
      .map((l) => {
        const toks = l.toks.filter((t) => t.x < 215);
        const p = toks.find((t) => PCT.test(t.str));
        const name = toks.filter((t) => t !== p).map((t) => t.str).join('');
        return p && name ? { name, pct: num(p.str), indent: toks[0].x > 60 } : undefined;
      })
      .filter((r): r is { name: string; pct: number; indent: boolean } => !!r);
    rows.forEach((r, i) => {
      if (r.indent || !rows[i + 1]?.indent) allocation.push({ name: r.name, pct: r.pct });
    });
  }
  const holdings = holdingsWithWrap(lines, /^前五大投資子標的$/, { xMin: 20, xMax: 215, height: 110 });
  // 撥回紀錄：月份列（2026/11 或 2026/ + 11/16 兩行）＋ 每單位金額列
  const dists: MonthlyReport['dists'] = [];
  const amountLine = lines.find((l) => l.toks.filter((t) => t.x > 260 && /^0\.\d{4,}$/.test(t.str)).length >= 3);
  if (amountLine) {
    const amounts = amountLine.toks.filter((t) => t.x > 260 && /^0\.\d{4,}$/.test(t.str));
    const above = lines.filter((l) => l.y > amountLine.y && l.y - amountLine.y < 30);
    for (const a of amounts) {
      const cx = (a.x + a.r) / 2;
      const col = above
        .flatMap((l) => l.toks.filter((t) => Math.abs((t.x + t.r) / 2 - cx) < 12).map((t) => ({ y: l.y, s: t.str })))
        .sort((p, q) => q.y - p.y)
        .map((p) => p.s)
        .join('');
      const m = /^(\d{4})\/(\d{2})(?:\/(\d{2}))?/.exec(col);
      if (m) dists.push({ month: `${m[1]}/${m[2]}`, ...(m[3] ? { date: `${m[1]}/${m[2]}/${m[3]}` } : {}), amount: a.str });
    }
  }
  return { allocation, holdings, dists };
}

/**
 * 名稱＋不帶 % 的比重（比重在最右邊），x 範圍內；表頭（標的名稱／基金名稱）略過。
 * 名稱折成好幾行、比重夾在中間（中國信託「…美國優質因數交易所交」「9.43」「易基金」）：沒有比重的行接到 20 點內最近的那一筆。
 */
function holdingsNumeric(lines: Line[], re: RegExp, area: Area): { name: string; pct: number }[] {
  const start = lines.find((l) => l.toks.some((t) => re.test(compact(t.str)) && t.x >= area.xMin - 5 && t.x < area.xMax));
  if (!start) return [];
  const rows = lines
    .filter((x) => x.y < start.y && x.y > start.y - (area.height ?? 150))
    .map((l) => ({ y: l.y, toks: l.toks.filter((t) => t.x >= area.xMin - 5 && t.x < area.xMax) }))
    .filter((r) => r.toks.length);
  const stopAt = area.stop ? rows.findIndex((r) => area.stop!.test(compact(r.toks.map((t) => t.str).join('')))) : -1;
  if (stopAt >= 0) rows.splice(stopAt);
  // 比重一定有小數點，避免把年份（如 2030）當成比重
  const isNum = (s: string) => /^\d+\.\d+%?$/.test(s);
  const hasVal = (r: (typeof rows)[number]) => {
    const last = r.toks.at(-1)!;
    return isNum(last.str) && last.x >= area.xMin + 120;
  };
  const vals = rows.filter(hasVal).map((r) => ({ r, parts: [{ y: r.y, s: r.toks.slice(0, -1).map((t) => t.str).join(' ') }] }));
  // 沒有比重的行（表頭除外）接到最近（20 點內）的那一筆
  for (const o of rows.filter((r) => !hasVal(r) && !/^(標的名稱|基金名稱)/.test(compact(r.toks.map((t) => t.str).join(''))))) {
    const near = vals.reduce<(typeof vals)[number] | undefined>((a, v) => (Math.abs(v.r.y - o.y) <= 20 && (!a || Math.abs(v.r.y - o.y) < Math.abs(a.r.y - o.y)) ? v : a), undefined);
    near?.parts.push({ y: o.y, s: o.toks.map((t) => t.str).join(' ') });
  }
  const out: { name: string; pct: number }[] = [];
  for (const v of vals) {
    const name = v.parts
      .sort((a, b) => b.y - a.y)
      .map((p) => p.s)
      .join(' ')
      .replace(/\s*-\s*/g, '-')
      .replace(/\s*([()（）])\s*/g, '$1')
      .replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (!name || /^(標的名稱|基金名稱)/.test(compact(name))) continue;
    out.push({ name, pct: num(v.r.toks.at(-1)!.str) });
  }
  return out;
}

/** 中國信託：前五大持股（比重不帶 %）；投組配置是圖片，讀不到（allocationInImage） */
function ctbc(lines: Line[]): HouseParts {
  return {
    allocation: [],
    allocationInImage: true,
    holdings: holdingsNumeric(lines, /^前五大持股$/, { xMin: 20, xMax: 240, height: 190, stop: /獨立經營管理/ }),
    dists: [],
  };
}

/** 施羅德：「資產配置 (%)」圖例兩欄（名稱 x≈316／392，數字在名稱右邊）；前五大主要持有子基金（比重不帶 %） */
function schroders(lines: Line[]): HouseParts {
  const head = lines.find((l) => l.toks.some((t) => t.str === '資產配置') && l.toks.some((t) => t.str === '區域配置'));
  const allocation: { name: string; pct: number }[] = [];
  if (head) {
    const regionX = head.toks.find((t) => t.str === '區域配置')!.x;
    const nameX = head.toks.find((t) => t.str === '資產配置')!.x;
    for (const l of lines.filter((x) => x.y < head.y && x.y > head.y - 60)) {
      const toks = l.toks.filter((t) => t.x >= nameX - 10 && t.x < regionX - 5).sort((a, b) => a.x - b.x);
      const names = toks.filter((t) => !/^[\d.]+%?$/.test(t.str));
      for (const n of names) {
        // 名稱右邊、下一個名稱之前最近的數字
        const next = names.find((m) => m.x > n.x);
        const v = toks.find((t) => /^[\d.]+%?$/.test(t.str) && t.x > n.x && (!next || t.x < next.x));
        if (v) allocation.push({ name: n.str, pct: num(v.str) });
      }
    }
  }
  return {
    allocation,
    holdings: holdingsNumeric(lines, /^前五大主要持有子基金$/, { xMin: 30, xMax: 300, height: 140 }),
    dists: [],
  };
}

// ── 撥回組成表（第 2 頁以後） ──

const MONTH_RE = /^(\d{4})(?:\/|年)(\d{1,2})(?:月|\/\d{1,2})?$/;

/**
 * 每次撥回的本金比例，整理成每月一筆、由新到舊、最多 12 個月。
 * - 台新、富達、復華：直表，一列一次，最左是月份或基準日，最右兩欄是收益比例、本金比例（合計 100）。
 *   表頭要有「本金」且在「收益」右邊才讀，欄位順序換了就當成讀不到。
 * - 安聯：橫表，月份在表頭，「本金/每單位撥回」一列。
 */
function capitalTable(lines: Line[]): { month: string; principalPct: number }[] | undefined {
  const byMonth = new Map<string, number>();
  const add = (label: string, pct: number) => {
    const m = MONTH_RE.exec(label)!;
    const month = `${m[1]}/${m[2].padStart(2, '0')}`;
    byMonth.set(month, Math.max(byMonth.get(month) ?? 0, pct));
  };
  const headAt = lines.findIndex((l) => {
    const profit = l.toks.find((t) => /收益|淨利益/.test(t.str));
    const principal = l.toks.find((t) => t.str.includes('本金'));
    return !!profit && !!principal && principal.x > profit.x && !/=/.test(l.text);
  });
  if (headAt >= 0) {
    // 表在表頭下方同一頁（換頁差 10000 點）；雙週撥回或多次加碼時列數較多，不能只看半頁
    for (const l of lines.slice(headAt + 1).filter((x) => lines[headAt].y - x.y < 800)) {
      const [first, ...rest] = l.toks;
      const [profit, principal] = rest.slice(-2);
      if (!MONTH_RE.test(first.str) || !principal || !NUM.test(profit.str) || !NUM.test(principal.str)) continue;
      if (Math.abs(num(profit.str) + num(principal.str) - 100) < 0.1) add(first.str, num(principal.str));
    }
  } else {
    const head = lines.find((l) => l.toks.filter((t) => MONTH_RE.test(t.str)).length >= 2);
    const label = head && lines.find((l) => l.y < head.y && head.y - l.y < 100 && l.toks.some((t) => /^本金[/／]/.test(t.str)));
    const row = label && lines.filter((l) => Math.abs(l.y - label.y) <= 6).find((l) => l.toks.some((t) => PCT.test(t.str)));
    if (head && row) {
      const vals = row.toks.filter((t) => PCT.test(t.str));
      const mid = (t: Tok) => (t.x + t.r) / 2;
      for (const c of head.toks.filter((t) => MONTH_RE.test(t.str))) {
        const v = vals.find((t) => Math.abs(mid(t) - mid(c)) < 15);
        if (v) add(c.str, num(v.str));
      }
    }
  }
  if (!byMonth.size) return undefined;
  return [...byMonth].map(([month, principalPct]) => ({ month, principalPct })).sort((a, b) => b.month.localeCompare(a.month)).slice(0, 12);
}

const HOUSE_PARTS: Record<House, (lines: Line[]) => HouseParts> = {
  貝萊德: blackrock,
  台新: taishin,
  復華: fuhwa,
  安聯: allianz,
  富達: fidelity,
  中國信託: ctbc,
  施羅德: schroders,
};

export interface ParsedMonthly extends MonthlyReport {
  house?: House;
}

/** 月報 PDF 的文字 → 月報資料；找不到資料日期就不是月報，回 undefined */
export function parseMonthlyItems(items: PdfItem[]): ParsedMonthly | undefined {
  const lines = toLines(items);
  const flat = compact(lines.map((l) => l.text).join(''));
  const date = reportDate(flat);
  if (!date) return undefined;
  const titleM = /法國巴黎人壽(.+?投資帳戶)[（(]?委託(.+?投信)運用操作/.exec(flat);
  const house =
    HOUSES.find((h) => titleM?.[2].startsWith(h)) ??
    HOUSES.find((h) => flat.includes(`${h}投信獨立經營管理`) || flat.startsWith(`${h}投資月報`) || flat.includes(`委託${h}投信`));
  // 標題寫法不同（施羅德「法國巴黎人壽委託施羅德投信投資帳戶-創新升級」）：投信名從「委託○○投信」取
  const managerName = titleM?.[2] ?? /委託(.{2,8}?投信)/.exec(flat)?.[1];

  const aum = field(lines, /^(帳戶規模|帳戶月底規模|最新帳戶規模)$/);
  const navRaw = field(lines, /^(帳戶淨值|最新淨值|每單位資產淨值|最新單位淨值|報價貨幣與帳戶淨值)$/);
  const currencyRaw = field(lines, /^(計價幣別|計價貨幣)$/) ?? /(美元|美金|台幣|新台幣|新臺幣|澳幣|人民幣)/.exec(aum ?? navRaw ?? '')?.[1];
  const perf = perfTable(lines);
  const volField = field(lines, /^年化標準差[（(]?1年[)）]?$/);
  const vol1yRaw = (perf.vol?.['1年'] != null ? num(perf.vol['1年']) : undefined) ?? (volField && PCT.test(volField.replace(/\s/g, '')) ? num(volField) : undefined);
  // 成立未滿一年的帳戶寫 0.00%：當成沒有
  const vol1y = vol1yRaw ? vol1yRaw : undefined;

  const fields: Record<string, string> = {};
  const fee = field(lines, /^(經理費|帳戶管理費|帳戶管理費率|經理\(管理\)費)$/, undefined, (v) => /^\D{0,4}\d/.test(v));
  if (fee) fields['管理費'] = fee;
  const scope = field(lines, /^(投資標的|投資範圍|可投資標的範圍)$/, undefined, (v) => !/^[\d.\s]+$/.test(v));
  if (scope) fields['投資標的'] = scope;
  const freq = field(lines, /^撥回頻率$/);
  if (freq) fields['撥回頻率'] = freq;
  const type = field(lines, /^帳戶類型$/);
  if (type) fields['帳戶類型'] = type;
  const rr = /RR\s?(\d)/.exec(field(lines, /^風險報酬等級$/) ?? '')?.[1];
  if (rr) fields['風險報酬等級'] = `RR${rr}`;

  const parts = house ? HOUSE_PARTS[house](lines) : { allocation: [], holdings: [], dists: [] };
  const perfOut: Record<string, string> = {};
  if (perf.total) {
    perf.withDist ??= perf.total;
    perf.exDist ??= perf.total;
  }
  for (const [k, label] of [
    ['withDist', '含撥回'],
    ['exDist', '不含撥回'],
    ['vol', '年化波動'],
  ] as const) {
    for (const [p, v] of Object.entries(perf[k] ?? {})) perfOut[`${label} ${p}`] = `${v}%`;
  }

  const out: ParsedMonthly = {
    reportDate: date,
    allocation: parts.allocation,
    holdings: parts.holdings,
    dists: parts.dists,
  };
  const capital = capitalTable(toLines(items, true));
  if (capital) out.capital = capital;
  if (house) out.house = house;
  if (titleM) out.title = `法國巴黎人壽${titleM[1]}`;
  if (managerName) out.manager = managerName;
  const fm = field(lines, /^(投資經理人|帳戶經理人|姓名|投資帳戶經理人學經歷)$/);
  if (fm) out.fundManager = fm;
  const custodian = field(lines, /^(保管銀行|保管機構)$/);
  if (custodian) out.custodian = custodian;
  const inception = field(lines, /^(成立日期|成立日|帳戶進場日|帳戶成立日)$/);
  if (inception) out.inception = inception.replace(/\s+/g, '').replace(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/, '$1/$2/$3').replace(/^(\d{4})-(\d{1,2})-(\d{1,2})$/, '$1/$2/$3');
  if (currencyRaw) out.currency = currencyRaw.replace(/^新(台|臺)幣$/, '台幣').replace(/^美金$/, '美元');
  if (navRaw) out.nav = /\d[\d.,]*/.exec(navRaw)?.[0];
  if (aum) out.aum = aum.replace(/\s+/g, ' ');
  if (vol1y != null) out.vol1y = vol1y;
  if (Object.keys(perfOut).length) out.perf = perfOut;
  if (Object.keys(fields).length) out.fields = fields;
  if (parts.allocationFromChart) out.allocationFromChart = true;
  if (parts.allocationInImage) out.allocationInImage = true;
  return out;
}
