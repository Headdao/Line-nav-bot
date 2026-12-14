import { FEATURED_CODES, NAME_OVERRIDES, QUERY_URL } from '../config.js';
import { defaultShortName } from '../core/naming.js';
import { buildLines, formatCodes, formatReport, siblings, type Catalog } from '../core/report.js';
import type { NavPoint } from '../core/types.js';
import { publicNavUrl } from '../scraper/fetch.js';

export interface BotData {
  catalog: Catalog;
  navs: Record<string, NavPoint>;
}

export interface UserStore {
  getCodes(userId: string): Promise<string[]>;
  setCodes(userId: string, codes: string[]): Promise<void>;
}

/** LINE 訊息物件（只用到文字＋快速回覆）。 */
export interface OutMessage {
  type: 'text';
  text: string;
  quickReply?: { items: { type: 'action'; action: { type: 'postback'; label: string; data: string; displayText: string } }[] };
}

const MAX_RESULTS = 10;
const opts = { nameOverrides: NAME_OVERRIDES, queryUrl: QUERY_URL };

export const HELP = [
  '📖 指令說明',
  '淨值：查看你訂閱的標的（未訂閱時顯示精選）',
  'DMA118：直接查一檔淨值',
  '訂閱 DMA118：用代號訂閱',
  '訂閱 豐收：用名稱或投信搜尋後訂閱',
  '取消訂閱 DMA118：取消訂閱',
  '我的標的：查看與移除已訂閱標的',
  '連結 DMA118：取得該檔官網頁面',
].join('\n');

const text = (t: string, quick?: { label: string; data: string; displayText: string }[]): OutMessage => ({
  type: 'text',
  text: t,
  ...(quick?.length
    ? { quickReply: { items: quick.slice(0, 13).map((q) => ({ type: 'action' as const, action: { type: 'postback' as const, ...q } })) } }
    : {}),
});

const label = (s: string) => (s.length > 20 ? s.slice(0, 19) + '…' : s);

function displayName(data: BotData, code: string): string {
  const f = data.catalog.funds.get(code)!;
  return NAME_OVERRIDES[code] ?? defaultShortName(f);
}

function report(data: BotData, codes: string[]): OutMessage[] {
  return formatReport(buildLines(data.catalog, data.navs, codes, opts), opts).map((t) => text(t));
}

/** 正規化代號：dma118、DMA 118 → DMA118 */
function parseCodes(s: string): string[] {
  return [...s.toUpperCase().matchAll(/DMA\s*(\d{1,3})/g)].map((m) => `DMA${m[1].padStart(3, '0')}`);
}

function search(data: BotData, keyword: string): string[] {
  const k = keyword.trim().toLowerCase();
  const groups = new Map<string, string[]>();
  for (const [code, f] of data.catalog.funds) {
    const hay = `${f.rawName} ${f.manager} ${f.seriesName} ${displayName(data, code)}`.toLowerCase();
    if (!hay.includes(k)) continue;
    const g = siblings(data.catalog, code);
    groups.set(g.join(','), g);
  }
  return [...groups.values()].map((g) => g[0]);
}

async function subscribe(data: BotData, users: UserStore, userId: string, codes: string[]): Promise<OutMessage[]> {
  const known = codes.filter((c) => data.catalog.funds.has(c));
  const unknown = codes.filter((c) => !data.catalog.funds.has(c));
  if (!known.length) return [text(`找不到 ${unknown.join('、')}，請確認代號。`)];
  const add = known.flatMap((c) => siblings(data.catalog, c));
  const next = [...new Set([...(await users.getCodes(userId)), ...add])].sort();
  await users.setCodes(userId, next);
  const names = [...new Set(known.map((c) => `${displayName(data, c)}(${formatCodes(siblings(data.catalog, c))})`))];
  return [text(`✅ 已訂閱：\n${names.join('\n')}${unknown.length ? `\n找不到：${unknown.join('、')}` : ''}\n\n輸入「淨值」即可查看。`)];
}

async function unsubscribe(data: BotData, users: UserStore, userId: string, codes: string[]): Promise<OutMessage[]> {
  const remove = new Set(codes.flatMap((c) => (data.catalog.funds.has(c) ? siblings(data.catalog, c) : [c])));
  const cur = await users.getCodes(userId);
  const next = cur.filter((c) => !remove.has(c));
  await users.setCodes(userId, next);
  return [text(next.length === cur.length ? '你沒有訂閱這檔標的。' : `已取消訂閱 ${formatCodes([...remove])}。`)];
}

async function myFunds(data: BotData, users: UserStore, userId: string): Promise<OutMessage[]> {
  const codes = (await users.getCodes(userId)).filter((c) => data.catalog.funds.has(c));
  if (!codes.length) return [text('你還沒有訂閱任何標的。\n輸入「訂閱 豐收」或「訂閱 DMA118」開始訂閱。')];
  const heads = [...new Set(codes.map((c) => siblings(data.catalog, c)[0]))];
  const lines = heads.map((h) => `• ${displayName(data, h)}(${formatCodes(siblings(data.catalog, h))})`);
  return [
    text(`📋 你的標的（${heads.length} 檔）\n${lines.join('\n')}\n\n點下方按鈕可移除。`, heads.map((h) => ({
      label: label(`移除 ${displayName(data, h)}`),
      data: `unsub:${h}`,
      displayText: `取消訂閱 ${h}`,
    }))),
  ];
}

/** 處理一則文字訊息，回傳要回覆的訊息。 */
export async function handleText(input: string, userId: string, data: BotData, users: UserStore): Promise<OutMessage[]> {
  const msg = input.trim();
  if (!data.catalog.funds.size) return [text('淨值資料準備中，請稍後再試。')];

  if (msg === '淨值') {
    const codes = (await users.getCodes(userId)).filter((c) => data.catalog.funds.has(c));
    if (codes.length) return report(data, codes);
    return [...report(data, FEATURED_CODES), text('以上是精選標的。想看自己的標的，輸入「訂閱 豐收」或「訂閱 DMA118」。')];
  }
  if (/^(說明|help|\?|？)$/i.test(msg)) return [text(HELP)];
  if (msg === '我的標的') return myFunds(data, users, userId);

  let m = msg.match(/^取消訂閱\s*(.+)$/);
  if (m) return unsubscribe(data, users, userId, parseCodes(m[1]));

  m = msg.match(/^訂閱\s*(.+)$/);
  if (m) {
    const codes = parseCodes(m[1]);
    if (codes.length) return subscribe(data, users, userId, codes);
    const hits = search(data, m[1]);
    if (!hits.length) return [text(`找不到含「${m[1].trim()}」的標的，換個關鍵字試試，例如投信名稱「中信」。`)];
    if (hits.length > MAX_RESULTS)
      return [text(`「${m[1].trim()}」符合 ${hits.length} 檔，請再縮小關鍵字（例如加上投信名稱）。`)];
    const lines = hits.map((h) => `• ${displayName(data, h)}(${formatCodes(siblings(data.catalog, h))})`);
    return [
      text(`🔍 找到 ${hits.length} 檔，點下方按鈕加入：\n${lines.join('\n')}`, hits.map((h) => ({
        label: label(`加入 ${displayName(data, h)}`),
        data: `sub:${h}`,
        displayText: `訂閱 ${h}`,
      }))),
    ];
  }

  m = msg.match(/^連結\s*(.+)$/);
  if (m) {
    const code = parseCodes(m[1])[0];
    if (!code || !data.catalog.funds.has(code)) return [text('請輸入正確代號，例如「連結 DMA118」。')];
    return [text(`🔗 ${displayName(data, code)}(${code})\n${publicNavUrl(code)}`)];
  }

  const direct = parseCodes(msg);
  if (direct.length && /^[\sDMAdma\d,，、/]+$/.test(msg)) {
    const codes = direct.filter((c) => data.catalog.funds.has(c)).flatMap((c) => siblings(data.catalog, c));
    if (!codes.length) return [text(`找不到 ${direct.join('、')}，請確認代號。`)];
    return report(data, codes);
  }

  return [text(`看不懂這個指令 🙏\n\n${HELP}`)];
}

export async function handlePostback(postback: string, userId: string, data: BotData, users: UserStore): Promise<OutMessage[]> {
  const [action, code] = postback.split(':');
  if (action === 'sub' && code) return subscribe(data, users, userId, [code]);
  if (action === 'unsub' && code) return unsubscribe(data, users, userId, [code]);
  return [];
}

export function welcome(data: BotData): OutMessage[] {
  const intro = text(`歡迎加入法巴人壽淨值速報 💎\n每個交易日中午後更新淨值。\n\n${HELP}`);
  return data.catalog.funds.size ? [intro, ...report(data, FEATURED_CODES)].slice(0, 5) : [intro];
}
