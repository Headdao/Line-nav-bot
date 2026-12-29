import type { TrackRecord } from '../core/track.js';
import { FEATURED_CODES, NAME_OVERRIDES } from '../config.js';
import { defaultShortName } from '../core/naming.js';
import { buildSubscriptionLines, formatCodes, formatReport, LINE_MAX_MESSAGES, seriesTags, siblings, type Catalog, type Subscription } from '../core/report.js';
import type { NavPoint } from '../core/types.js';
import { publicNavUrl } from '../scraper/fetch.js';
import { hitsMessage, type AlertHit } from '../core/alerts.js';
import { nextBaseDate } from '../core/dist-rule.js';
import { taipeiNow } from '../core/calendar.js';
import type { ProfileIndexEntry } from '../job/profiles.js';
import { UNIFIED_DISCLAIMER } from '../core/app-config.js';
import { highlightLines } from '../core/highlights.js';
import type { MonthlyFacts } from '../core/monthly.js';
import { normalizeExcluded, removeFund, unexclude } from '../core/subs.js';

export interface BotData {
  catalog: Catalog;
  navs: Record<string, NavPoint>;
  /** 短網址網域，例如 https://n.example.com；有設定時回覆用 {linkBase}/DMA100，否則用官網長網址 */
  linkBase?: string;
  /** 速報頁尾（config/app.disclaimers.report）；未設定時用預設 */
  footer?: string;
  /** snapshots/latest.perf（計畫 PR 3b 開始每天寫入；還沒有時為 undefined） */
  perf?: Record<string, unknown>;
  /** 單檔查詢顯示的績效期間（config/app.perfPeriods） */
  perfPeriods?: string[];
  /** snapshots/latest.profileIndex：撥回基準日規則與 RR（計畫 PR 10） */
  profileIndex?: Record<string, ProfileIndexEntry>;
  /** 台北今天 YYYY-MM-DD（推算下一次基準日用；測試可固定） */
  today?: string;
  /** snapshots/latest.focusIndex：聚焦帳戶各代號的一年波動、辣度（計畫 PR 12）與月報重點數字 */
  focusIndex?: Record<string, { account: string; vol1y?: number; spice?: string; facts?: MonthlyFacts }>;
}

/**
 * 一組代號的撥回基準日：從組頭開始找第一個有規則、不是「無」的代號。
 * 認得的規則回傳下一次日期；認不出來的只回傳原文。
 */
export function baseDateOf(data: BotData, head: string): { code: string; rule: string; next?: string } | undefined {
  for (const c of siblings(data.catalog, head)) {
    const e = data.profileIndex?.[c];
    if (!e?.rule || e.kind?.kind === 'none') continue;
    const next = nextBaseDate(e.kind, data.today ?? taipeiNow().date);
    return { code: c, rule: e.rule, ...(next ? { next: next.date } : {}) };
  }
  return undefined;
}

/** 某檔標的的官網淨值頁連結（有短網址網域時用短網址）。 */
export function navLink(data: BotData, code: string): string {
  return data.linkBase ? `${data.linkBase.replace(/\/+$/, '')}/${code}` : publicNavUrl(code);
}

export interface UserStore {
  getSubs(userId: string): Promise<Subscription>;
  setSubs(userId: string, sub: Subscription): Promise<void>;
}

/** LINE 訊息物件（只用到文字＋快速回覆）。 */
export interface OutMessage {
  type: 'text';
  text: string;
  quickReply?: { items: { type: 'action'; action: { type: 'postback'; label: string; data: string; displayText: string } }[] };
}

const MAX_RESULTS = 10;
// 比爾 2026-12-15：速報最下方不放查詢連結
const opts = { nameOverrides: NAME_OVERRIDES };

export const HELP = [
  '📖 指令說明',
  '淨值：查看你訂閱的標的（未訂閱時顯示精選）',
  'DMA118：直接查一檔淨值（附官網連結）',
  '好勢承雙：也可以直接打帳戶簡稱查淨值',
  '訂閱 DMA118：用代號訂閱',
  '訂閱 豐收：用名稱或投信搜尋後訂閱',
  '訂閱 好利成彰：訂閱整個商品（好利成彰、華利滿載、金色榮耀、新滿威利）',
  '商品 DMA094：查這檔標的上架在哪些商品',
  '放在 DMA094 金色榮耀：指定查淨值時放在哪個商品下',
  '取消訂閱 DMA118：取消訂閱',
  '我的標的：查看與移除已訂閱標的',
  '連結 DMA118：取得該檔官網頁面',
  '（商品、取消訂閱、連結也可以用帳戶簡稱）',
].join('\n');

const text = (t: string, quick?: { label: string; data: string; displayText: string }[]): OutMessage => ({
  type: 'text',
  text: t,
  ...(quick?.length
    ? { quickReply: { items: quick.slice(0, 13).map((q) => ({ type: 'action' as const, action: { type: 'postback' as const, ...q } })) } }
    : {}),
});

const label = (s: string) => (s.length > 20 ? s.slice(0, 19) + '…' : s);

export function displayName(data: BotData, code: string): string {
  const f = data.catalog.funds.get(code)!;
  return NAME_OVERRIDES[code] ?? defaultShortName(f);
}

/** 名稱加合併代號，例如「摩根-豐收富利PLUS(DMA114/115)」；已下架的標的只顯示代號。 */
export function nameWithCodes(data: BotData, code: string): string {
  if (!data.catalog.funds.has(code)) return code;
  return `${displayName(data, code)}(${formatCodes(siblings(data.catalog, code))})`;
}

/**
 * 「淨值」回覆加上到價提醒（SPEC §3.6）：有命中時在速報前多一則，速報本身不動，轉貼不會帶到提醒。
 * LINE 一次 reply 最多 5 則；速報已經用滿 5 則時（極少見），提醒併進第一則的最前面，不丟掉速報的任何一段。
 */
/** 跟分享圖卡 pct() 一樣：四捨五入後是 0 就不加正負號（不印 -0.00%） */
const signedPct = (n: number) => {
  const s = Math.abs(n).toFixed(2);
  return Number(s) === 0 ? `${s}%` : `${n > 0 ? '+' : '-'}${s}%`;
};

type PerfLike = {
  asOf?: string;
  withDist?: Record<string, number>;
  withoutDist?: Record<string, number>;
  track?: TrackRecord;
  dist?: { count?: number; amount: number; baseDate: string; baseNav?: number; rate?: number; navBasis?: string; currency?: string };
};

/**
 * 單檔查詢的績效與撥回（SPEC §3.4）：含撥回的幾個期間（config.perfPeriods）、當次撥回率。
 * 撥回警語已含在整則最下方的統一警語裡，這裡不再另加一行（比爾 2026/12/17：上下警語重複）。
 * 同組（月撥現／轉投入）數字相同時只列一次；沒有績效資料時回傳空字串。
 * tag：同一則裡有同名帳戶時標在名稱後面，例如「DMA124 月撥現」，才分得出是哪個級別。
 */
export function perfBlock(data: BotData, head: string, tag = ''): string {
  const periods = data.perfPeriods?.length ? data.perfPeriods : ['一個月', '一年', '成立以來'];
  const group = siblings(data.catalog, head);
  const perfOf = (c: string) => data.perf?.[c] as PerfLike | undefined;
  const lines: string[] = [];
  const seen = new Map<string, string>();
  let asOf = '';
  let withPerf = 0;
  for (const c of group) {
    const p = perfOf(c);
    const parts = periods.filter((k) => p?.withDist?.[k] != null).map((k) => `${k} ${signedPct(p!.withDist![k])}`);
    if (!parts.length) continue;
    withPerf++;
    asOf ||= p?.asOf ?? '';
    const key = parts.join('｜');
    if (seen.has(key)) continue;
    seen.set(key, c);
    lines.push(`${c} ${data.catalog.funds.get(c)?.variant ?? ''}：${key}`);
  }
  // 撥回：從組頭開始找第一個有撥回的代號
  let dist = '';
  for (const c of group) {
    const d = perfOf(c)?.dist;
    if (!d?.baseDate) continue;
    const navLabel = d.navBasis === 'payDate' ? '撥回日淨值' : '基準日淨值';
    const cur = d.currency ? ` ${d.currency}` : '';
    dist =
      d.rate != null && d.baseNav
        ? `💰 當次撥回率 ${d.rate.toFixed(3)}%（${c}，每單位 ${d.amount}${cur} ÷ ${navLabel} ${d.baseNav}，基準日 ${d.baseDate}）`
        : `💰 當次撥回每單位 ${d.amount}${cur}（${c}，基準日 ${d.baseDate}，${navLabel}待更新）`;
    break;
  }
  // 聚焦標的：加一行辣度（SPEC §3.11.2，不附 LIFF 連結）
  const fi = data.focusIndex?.[head];
  const spiceLine = fi?.spice && fi.vol1y != null ? `🌶️ 辣度：${fi.spice}（一年波動 ${fi.vol1y.toFixed(1)}%）` : '';
  // 聚焦標的：配置、亮點、留意（比爾 2026/12/29，SPEC §3.4.1）；同組淨值相同，取第一個有資料的代號
  const factsCode = group.find((c) => data.focusIndex?.[c]?.facts);
  const perfCode = group.find((c) => perfOf(c)?.withDist);
  const p0 = perfCode ? perfOf(perfCode) : undefined;
  const nav = data.navs[head];
  const hl = highlightLines({
    ...(nav && Number(nav.nav) > 0 ? { nav: { date: nav.date, nav: Number(nav.nav) } } : {}),
    perf: p0,
    distCount: group.map((c) => perfOf(c)?.dist?.count).find((n) => n != null),
    track: { roll3y: p0?.track?.roll3y, streak: group.map((c) => perfOf(c)?.track?.streak).find((s) => s) },
    currency: data.catalog.funds.get(head)?.currency,
    facts: factsCode ? data.focusIndex![factsCode].facts : undefined,
  });
  const base = baseDateOf(data, head);
  const baseLine = base && (base.next ? `📅 下一次撥回基準日 ${base.next}（${base.rule}）` : `📅 撥回基準日：${base.rule}`);
  if (!lines.length && !dist && !baseLine && !spiceLine && !hl.allocation && !hl.notes.length) return '';
  // 單一代號，或同組每檔都有績效且數字相同時，不必寫出代號；只有部分代號有資料時要寫，才看得出是哪個級別
  const perfLines = group.length === 1 || (lines.length === 1 && withPerf === group.length) ? lines.map((l) => l.replace(/^[^：]+：/, '')) : lines;
  const title = `${displayName(data, head)}${tag ? `(${tag})` : ''}`;
  return [
    // 有標代號時，沒有績效也要有標題，否則下面的撥回與基準日看不出是哪一檔
    ...(perfLines.length ? [`📈 ${title} 績效（含撥回${asOf ? `，${asOf}` : ''}）`, ...perfLines] : tag ? [`📈 ${title}`] : []),
    ...(hl.allocation ? [hl.allocation] : []),
    ...(spiceLine ? [spiceLine] : []),
    ...(dist ? [dist] : []),
    ...(baseLine ? [baseLine] : []),
    ...hl.notes,
  ].join('\n');
}

export function withAlertHits(report: OutMessage[], hits: AlertHit[], data: BotData): OutMessage[] {
  if (!hits.length) return report;
  const note = hitsMessage(hits, (c) => nameWithCodes(data, c));
  if (report.length < LINE_MAX_MESSAGES) return [text(note.slice(0, 5000)), ...report];
  const [first, ...rest] = report;
  return [{ ...first, text: `${note}\n\n${first.text}`.slice(0, 5000) }, ...rest];
}

/** 某檔標的上架的商品清單與最新淨值。 */
function productsOf(data: BotData, code: string): string {
  const f = data.catalog.funds.get(code)!;
  const products = data.catalog.series.filter((s) => s.codes.includes(code));
  const names = (products.length ? products.map((s) => s.name) : f.allSeries).map((n) => `• ${n}`);
  const nav = data.navs[code];
  return [
    `🏷️ ${displayName(data, code)}(${formatCodes(siblings(data.catalog, code))})`,
    `上架商品（${names.length}）：`,
    ...names,
    ...(nav ? [`最新淨值：${nav.nav}（${nav.date}）`] : []),
  ].join('\n');
}

/** 清單中的一行：名稱(代號)《所屬系列…》 */
const fundItem = (data: BotData, code: string) =>
  `${displayName(data, code)}(${formatCodes(siblings(data.catalog, code))})${seriesTags(data.catalog, code)}`;

function report(data: BotData, sub: Subscription): OutMessage[] {
  const o = { ...opts, footer: data.footer };
  return formatReport(buildSubscriptionLines(data.catalog, data.navs, sub, o), o).map((t) => text(t));
}

const completeSeries = (data: BotData, name: string) =>
  data.catalog.series.find((s) => s.complete && s.name === name.trim().replace(/[《》]/g, ''));

/** 正規化代號：dma118、DMA 118 → DMA118 */
function parseCodes(s: string): string[] {
  return [...s.toUpperCase().matchAll(/DMA\s*(\d{1,3})/g)].map((m) => `DMA${m[1].padStart(3, '0')}`);
}

/** 名稱比對用：全形轉半形、小寫、台＝臺、去掉書名號引號。 */
const fold = (s: string) => s.normalize('NFKC').toLowerCase().replace(/臺/g, '台').replace(/[《》「」]/g, '');
/** 再去掉空白與連字號：「中信-豐收富利3 AB雙核心」和「中信豐收富利3AB雙核心」視為相同 */
const squash = (s: string) => fold(s).replace(/[\s\-–—]+/g, '');
/** 以空白或連字號分開的每一段都要符合，例如「安聯 好勢承雙」 */
const terms = (s: string) => fold(s).split(/[\s\-–—]+/).filter(Boolean);

/** 一檔標的可被認得的名稱：顯示簡稱、投信＋帳戶名稱（含與不含幣別字樣）、投信全名。 */
function namesOf(data: BotData, code: string): string[] {
  const f = data.catalog.funds.get(code)!;
  const account = f.account.replace(/^(?:新[臺台]幣|外幣)/, '') + f.suffix;
  const managerFull = f.rawName.match(/委託(.+?)(?:投信|投顧)/)?.[1] ?? '';
  return [displayName(data, code), defaultShortName(f), f.manager + account, managerFull + account].map(squash);
}

/** 符合條件的標的，合併列示的同組只回傳第一個代號。 */
function headsWhere(data: BotData, hit: (code: string) => boolean): string[] {
  const heads = new Set<string>();
  for (const code of data.catalog.funds.keys()) if (hit(code)) heads.add(siblings(data.catalog, code)[0]);
  // 依代號排序，跟速報的淨值順序一致
  return [...heads].sort();
}

/** 「訂閱 關鍵字」的搜尋：官網全名、投信、系列、簡稱都比對。 */
function search(data: BotData, keyword: string): string[] {
  const ts = terms(keyword);
  if (!ts.length) return [];
  return headsWhere(data, (code) => {
    const f = data.catalog.funds.get(code)!;
    const hay = [squash(f.rawName), squash(f.seriesName), ...namesOf(data, code)].join('|');
    return hay.includes(squash(keyword)) || ts.every((t) => hay.includes(t));
  });
}

/**
 * 用帳戶簡稱找標的（沒打「訂閱」時）。只比對投信與帳戶名稱，不比對官網全名裡的警語等字樣，
 * 免得一般聊天被當成查詢；至少兩個字。打出完整簡稱時只取那一檔（「摩根-豐收富利」不會連 PLUS 一起列）。
 */
export function findByName(data: BotData, input: string): string[] {
  const q = squash(input);
  if (Array.from(q).length < 2) return [];
  const exact = headsWhere(data, (code) => namesOf(data, code).includes(q));
  if (exact.length) return exact;
  const ts = terms(input);
  return headsWhere(data, (code) => {
    const hay = namesOf(data, code).join('|');
    return hay.includes(q) || ts.every((t) => hay.includes(t));
  });
}

/** 是不是同一個帳戶（只差配息方式，例如好勢承雙的月撥現與累積）。 */
const sameAccount = (data: BotData, heads: string[]) => new Set(heads.map((h) => displayName(data, h))).size === 1;

/** 選單按鈕文字：清單裡有同名的標的時加上代號，才分得出來。LINE 上限 20 字，過長時截短名稱。 */
function pickLabel(data: BotData, verb: string, head: string, heads: string[]): string {
  const name = displayName(data, head);
  const tail = heads.some((h) => h !== head && displayName(data, h) === name) ? ` ${head}` : '';
  const room = 20 - verb.length - 1 - tail.length;
  return `${verb} ${name.length > room ? `${name.slice(0, room - 1)}…` : name}${tail}`;
}

const tooMany = (keyword: string, n: number) => text(`「${keyword.trim()}」符合 ${n} 檔，請再縮小關鍵字（例如加上投信名稱）。`);

/** 簡稱符合好幾個帳戶：列出來讓好友點選。 */
function choose(data: BotData, keyword: string, heads: string[], verb: string, action: string, shown: (h: string) => string): OutMessage {
  if (heads.length > MAX_RESULTS) return tooMany(keyword, heads.length);
  return text(
    `🔍 找到 ${heads.length} 檔，點下方按鈕${verb}：\n${heads.map((h) => `• ${fundItem(data, h)}`).join('\n')}`,
    heads.map((h) => ({ label: pickLabel(data, verb, h, heads), data: `${action}:${h}`, displayText: shown(h) })),
  );
}

async function subscribe(data: BotData, users: UserStore, userId: string, codes: string[]): Promise<OutMessage[]> {
  const known = codes.filter((c) => data.catalog.funds.has(c));
  const unknown = codes.filter((c) => !data.catalog.funds.has(c));
  if (!known.length) return [text(`找不到 ${unknown.join('、')}，請確認代號。`)];
  let cur = await users.getSubs(userId);
  // 之前從整個商品移除過的，只加回那個商品（由商品涵蓋），不另記單檔，免得日後取消商品時留下來
  const add: string[] = [];
  for (const c of known) {
    const r = unexclude(data.catalog, cur, c);
    cur = r.sub;
    if (!r.restored.some((s) => cur.series.includes(s))) add.push(...siblings(data.catalog, c));
  }
  await users.setSubs(userId, { ...cur, codes: [...new Set([...cur.codes, ...add])].sort() });
  const names = [...new Set(known.map((c) => fundItem(data, c)))];
  const done = text(`✅ 已訂閱：\n${names.join('\n')}${unknown.length ? `\n找不到：${unknown.join('、')}` : ''}\n\n輸入「淨值」即可查看。`);
  // 上架多個商品的標的，請好友選擇要放在哪個商品下
  const heads = [...new Set(known.map((c) => siblings(data.catalog, c)[0]))];
  const asks = heads
    .map((h) => ({ h, products: productNames(data, h) }))
    .filter((x) => x.products.length > 1)
    .map(({ h, products }) =>
      text(
        `${displayName(data, h)}(${formatCodes(siblings(data.catalog, h))}) 上架在 ${products.length} 個商品，查淨值時要放在哪個商品下？\n（沒選的話放在《${products[0]}》）`,
        products.map((p) => ({ label: label(`放在 ${p}`), data: `place:${h}:${p}`, displayText: `${h} 放在 ${p}` })),
      ),
    );
  return [done, ...asks].slice(0, 5);
}

/** 標的上架的商品名稱；主要商品排第一。 */
export function productNames(data: BotData, code: string): string[] {
  const f = data.catalog.funds.get(code)!;
  const all = data.catalog.series.filter((s) => s.codes.includes(code)).map((s) => s.name);
  const names = all.length ? all : f.allSeries;
  return [f.seriesName, ...names.filter((n) => n !== f.seriesName)];
}

async function place(data: BotData, users: UserStore, userId: string, code: string, product: string): Promise<OutMessage[]> {
  const head = siblings(data.catalog, code)[0];
  if (!head || !productNames(data, head).includes(product)) return [text('這檔標的沒有上架在這個商品。')];
  const cur = await users.getSubs(userId);
  await users.setSubs(userId, { ...cur, placement: { ...(cur.placement ?? {}), [head]: product } });
  return [text(`好的，${displayName(data, head)}(${formatCodes(siblings(data.catalog, head))}) 會放在《${product}》下。`)];
}

async function unsubscribe(data: BotData, users: UserStore, userId: string, codes: string[]): Promise<OutMessage[]> {
  let cur = await users.getSubs(userId);
  let single = false;
  const from = new Set<string>();
  for (const c of codes) {
    const r = removeFund(data.catalog, cur, c);
    cur = r.sub;
    single ||= r.single;
    r.from.forEach((s) => from.add(s));
  }
  if (!single && !from.size) return [text('你沒有訂閱這檔標的。')];
  await users.setSubs(userId, cur);
  const shown = formatCodes([...new Set(codes.flatMap((c) => (data.catalog.funds.has(c) ? siblings(data.catalog, c) : [c])))]);
  // 整個商品訂閱裡的標的：商品照樣訂閱（之後新上架的照樣加入），只是不再顯示這檔（比爾 2026/12/18）
  const note = from.size ? `\n《${[...from].join('》《')}》其他標的照常顯示；要加回，輸入「訂閱 ${codes[0]}」。` : '';
  return [text(`已取消訂閱 ${shown}。${note}`)];
}

/** 移除已下架的訂閱，回傳整理後的訂閱與提示（沒有下架時提示為 undefined）。 */
async function pruneSubs(data: BotData, users: UserStore, userId: string): Promise<{ sub: Subscription; notice?: OutMessage }> {
  const sub = await users.getSubs(userId);
  const goneCodes = sub.codes.filter((c) => !data.catalog.funds.has(c));
  const liveSeries = new Set(data.catalog.series.filter((s) => s.complete).map((s) => s.name));
  const goneSeries = sub.series.filter((s) => !liveSeries.has(s));
  if (!goneCodes.length && !goneSeries.length) return { sub };
  const series = sub.series.filter((s) => liveSeries.has(s));
  const next = { ...sub, codes: sub.codes.filter((c) => !goneCodes.includes(c)), series, ...(sub.excluded ? { excluded: normalizeExcluded(data.catalog, series, sub.excluded) } : {}) };
  await users.setSubs(userId, next);
  const items = [...goneSeries.map((s) => `《${s}》`), ...(goneCodes.length ? [formatCodes(goneCodes)] : [])];
  return { sub: next, notice: text(`⚠️ 你訂閱的 ${items.join('、')} 已從官網下架，已自動移除。`) };
}

async function setSeries(users: UserStore, userId: string, name: string, on: boolean): Promise<OutMessage[]> {
  const cur = await users.getSubs(userId);
  const has = cur.series.includes(name);
  if (on === has) return [text(on ? `你已經訂閱《${name}》了。` : `你沒有訂閱《${name}》。`)];
  const series = on ? [...cur.series, name] : cur.series.filter((s) => s !== name);
  // 重新訂閱或取消整個商品：之前移除的清單一併清掉
  const excluded = Object.fromEntries(Object.entries(cur.excluded ?? {}).filter(([k]) => k !== name));
  await users.setSubs(userId, { ...cur, series, excluded });
  return [text(on ? `✅ 已訂閱整個《${name}》商品。\n輸入「淨值」即可查看。` : `已取消訂閱《${name}》。`)];
}

async function myFunds(data: BotData, users: UserStore, userId: string): Promise<OutMessage[]> {
  const { sub, notice } = await pruneSubs(data, users, userId);
  const pre = notice ? [notice] : [];
  const codes = sub.codes;
  if (!codes.length && !sub.series.length) return [...pre, text('你還沒有訂閱任何標的。\n輸入「訂閱 豐收」或「訂閱 DMA118」開始訂閱。')];
  const heads = [...new Set(codes.map((c) => siblings(data.catalog, c)[0]))];
  const lines = [
    ...sub.series.map((s) => {
      const ex = [...new Set((sub.excluded?.[s] ?? []).filter((c) => data.catalog.funds.has(c)).map((c) => siblings(data.catalog, c)[0]))];
      return `• 《${s}》整個商品${ex.length ? `（已移除：${ex.map((h) => displayName(data, h)).join('、')}）` : ''}`;
    }),
    ...heads.map((h) => `• ${fundItem(data, h)}`),
  ];
  const buttons = [
    ...sub.series.map((s) => ({ label: label(`移除 ${s}`), data: `unseries:${s}`, displayText: `取消訂閱 ${s}` })),
    ...heads.map((h) => ({ label: pickLabel(data, '移除', h, heads), data: `unsub:${h}`, displayText: `取消訂閱 ${h}` })),
  ];
  return [...pre, text(`📋 你的訂閱（${lines.length} 項）\n${lines.join('\n')}\n\n點下方按鈕可移除。`, buttons)];
}

/** 直接查標的（代號、簡稱或按鈕）的回覆：淨值、績效與撥回、官網連結。 */
function fundReport(data: BotData, codes: string[]): OutMessage[] {
  // 直接查代號時附上每檔自己的官網淨值頁（月撥現／轉投入同淨值，連到第一個代號）
  const heads = [...new Set(codes.map((c) => siblings(data.catalog, c)[0]))];
  const links = heads.map((h) => `${h}：${navLink(data, h)}`).join('\n');
  const out = report(data, { codes, series: [] });
  // 警語只放一次，在整則最下方（比爾 2026/12/17）：先把速報頁尾拿掉，接在官網連結後面
  const footer = data.footer ?? UNIFIED_DISCLAIMER;
  const lastRaw = out.at(-1)!;
  const last = lastRaw.text.endsWith(`\n\n${footer}`) ? { ...lastRaw, text: lastRaw.text.slice(0, -(footer.length + 2)) } : lastRaw;
  // 績效與撥回（計畫 PR 3b）放在官網連結前面
  const tagOf = (h: string) => {
    if (!heads.some((o) => o !== h && displayName(data, o) === displayName(data, h))) return '';
    const group = siblings(data.catalog, h);
    const variants = [...new Set(group.map((c) => data.catalog.funds.get(c)!.variant).filter(Boolean))].join('／');
    return [formatCodes(group), variants].filter(Boolean).join(' ');
  };
  const perf = heads.map((h) => perfBlock(data, h, tagOf(h))).filter(Boolean).join('\n\n');
  const extra = `${perf ? `${perf}\n\n` : ''}🔗 官網淨值\n${links}\n\n${footer}`;
  const merged = `${last.text}\n\n${extra}`;
  return merged.length <= 5000 ? [...out.slice(0, -1), { ...last, text: merged }] : [...out, text(extra.slice(0, 5000))].slice(0, 5);
}

/** 處理一則文字訊息，回傳要回覆的訊息。 */
export async function handleText(input: string, userId: string, data: BotData, users: UserStore): Promise<OutMessage[]> {
  const msg = input.trim();
  if (!data.catalog.funds.size) return [text('淨值資料準備中，請稍後再試。')];

  if (msg === '淨值') {
    const { sub, notice } = await pruneSubs(data, users, userId);
    const pre = notice ? [notice] : [];
    if (sub.codes.length || sub.series.length) return [...pre, ...report(data, sub)].slice(0, 5);
    return [...pre, ...report(data, { codes: FEATURED_CODES, series: [] }), text('以上是精選標的。想看自己的標的，輸入「訂閱 豐收」或「訂閱 DMA118」。')];
  }
  if (/^(說明|help|\?|？)$/i.test(msg)) return [text(HELP)];
  if (msg === '我的標的') return myFunds(data, users, userId);

  let m = msg.match(/^取消訂閱\s*(.+)$/);
  if (m) {
    const s = completeSeries(data, m[1]);
    if (s) return setSeries(users, userId, s.name, false);
    const codes = parseCodes(m[1]);
    if (codes.length) return unsubscribe(data, users, userId, codes);
    const named = findByName(data, m[1]);
    if (!named.length) return [text(`找不到含「${m[1].trim()}」的標的，請用代號或帳戶簡稱，例如「取消訂閱 DMA118」。`)];
    // 只看有訂閱的；剩一檔就直接取消，好幾檔時讓好友點選，不一次全部取消
    const cur = await users.getSubs(userId);
    const mine = named.filter((h) => {
      const r = removeFund(data.catalog, cur, h);
      return r.single || r.from.length > 0;
    });
    if (mine.length > 1) return [choose(data, m[1], mine, '移除', 'unsub', (h) => `取消訂閱 ${h}`)];
    return unsubscribe(data, users, userId, mine);
  }

  m = msg.match(/^訂閱\s*(.+)$/);
  if (m) {
    const s = completeSeries(data, m[1]);
    if (s) return setSeries(users, userId, s.name, true);
    const codes = parseCodes(m[1]);
    if (codes.length) return subscribe(data, users, userId, codes);
    const hits = search(data, m[1]);
    if (!hits.length) return [text(`找不到含「${m[1].trim()}」的標的，換個關鍵字試試，例如投信名稱「中信」。`)];
    return [choose(data, m[1], hits, '加入', 'sub', (h) => `訂閱 ${h}`)];
  }

  m = msg.match(/^放在\s*(DMA\s*\d{1,3})\s*(.+)$/i);
  if (m) {
    const code = parseCodes(m[1])[0];
    if (!code || !data.catalog.funds.has(code)) return [text('請輸入正確代號，例如「放在 DMA094 金色榮耀」。')];
    return place(data, users, userId, code, m[2].trim().replace(/[《》]/g, ''));
  }

  m = msg.match(/^商品\s*(.+)$/);
  if (m) {
    const typed = parseCodes(m[1]);
    const codes = typed.length ? typed.filter((c) => data.catalog.funds.has(c)) : findByName(data, m[1]);
    if (!codes.length) return [text('請輸入正確代號或帳戶簡稱，例如「商品 DMA094」。')];
    if (!typed.length && codes.length > MAX_RESULTS) return [tooMany(m[1], codes.length)];
    const heads = [...new Set(codes.map((c) => siblings(data.catalog, c)[0]))];
    return [text(heads.map((h) => productsOf(data, h)).join('\n\n'))];
  }

  m = msg.match(/^連結\s*(.+)$/);
  if (m) {
    const typed = parseCodes(m[1]);
    const codes = typed.length ? typed.slice(0, 1).filter((c) => data.catalog.funds.has(c)) : findByName(data, m[1]);
    if (!codes.length) return [text('請輸入正確代號或帳戶簡稱，例如「連結 DMA118」。')];
    if (codes.length > MAX_RESULTS) return [tooMany(m[1], codes.length)];
    return [text(codes.map((c) => `🔗 ${displayName(data, c)}(${c})\n${navLink(data, c)}`).join('\n\n'))];
  }

  const direct = parseCodes(msg);
  if (direct.length && /^[\sDMAdma\d,，、/]+$/.test(msg)) {
    const codes = direct.filter((c) => data.catalog.funds.has(c)).flatMap((c) => siblings(data.catalog, c));
    if (!codes.length) return [text(`找不到 ${direct.join('、')}，請確認代號。`)];
    return fundReport(data, codes);
  }

  // 帳戶簡稱：同一個帳戶直接回淨值，好幾個帳戶時列出來選
  const named = findByName(data, msg);
  if (named.length) {
    if (sameAccount(data, named)) return fundReport(data, named.flatMap((h) => siblings(data.catalog, h)));
    return [choose(data, msg, named, '查詢', 'nav', (h) => h)];
  }

  return [text(`看不懂這個指令 🙏\n\n${HELP}`)];
}

export async function handlePostback(postback: string, userId: string, data: BotData, users: UserStore): Promise<OutMessage[]> {
  const [action, code, arg] = postback.split(':');
  if (action === 'place' && code && arg) return place(data, users, userId, code, arg);
  if (action === 'nav' && code) {
    const codes = siblings(data.catalog, code);
    return codes.length ? fundReport(data, codes) : [text(`找不到 ${code}，可能已從官網下架。`)];
  }
  if (action === 'sub' && code) return subscribe(data, users, userId, [code]);
  if (action === 'unsub' && code) return unsubscribe(data, users, userId, [code]);
  if (action === 'unseries' && code) return setSeries(users, userId, code, false);
  return [];
}

/**
 * 整理一份完整的訂閱（LIFF 整批送來時用）：
 * - 代號：只留目前清單上的，補齊合併列示的同組代號，排序去重
 * - 整個商品：只留可整個訂閱的商品
 * - 放在哪個商品：只留有訂閱的組、而且這組真的上架在那個商品；鍵統一用組內第一個代號
 */
export function normalizeSubs(data: BotData, sub: Subscription): Subscription {
  const codes = [...new Set(sub.codes.map((c) => c.toUpperCase()).filter((c) => data.catalog.funds.has(c)).flatMap((c) => siblings(data.catalog, c)))].sort();
  const complete = new Set(data.catalog.series.filter((s) => s.complete).map((s) => s.name));
  const series = [...new Set(sub.series.filter((s) => complete.has(s)))];
  const placement: Record<string, string> = {};
  for (const [k, v] of Object.entries(sub.placement ?? {})) {
    const code = k.toUpperCase();
    if (!codes.includes(code)) continue;
    const head = siblings(data.catalog, code)[0];
    if (productNames(data, head).includes(v)) placement[head] = v;
  }
  return { codes, series, placement, excluded: normalizeExcluded(data.catalog, series, sub.excluded) };
}

/** v2 歡迎訊息（SPEC §3.12）：引導點四格選單，不放 LIFF 連結，也不列全部文字指令（打「說明」看）。 */
export const WELCOME_V2 =
  '歡迎加入法巴人壽淨值速報 💎\n每個交易日中午後更新淨值。\n\n點下方選單「查詢淨值」看速報，「我的標的」「搜尋訂閱」挑選你要追蹤的標的，「聚焦標的」看精選帳戶的特色。\n\n想用文字指令，打「說明」。';

/**
 * 加好友的歡迎訊息加精選速報。v2Launched（config/app）為 true 前沿用 v1 文案：
 * 正式上線前新好友看到的還是 v1 選單，引導去點四格會對不上。
 */
export function welcome(data: BotData, v2Launched = false): OutMessage[] {
  const intro = text(v2Launched ? WELCOME_V2 : `歡迎加入法巴人壽淨值速報 💎\n每個交易日中午後更新淨值。\n\n${HELP}`);
  return data.catalog.funds.size ? [intro, ...report(data, { codes: FEATURED_CODES, series: [] })].slice(0, 5) : [intro];
}
