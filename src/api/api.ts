/**
 * LIFF 用的 REST API（SPEC §3.3），跟 webhook 同一個 Cloud Run 服務的 /api/** 路由。
 * 這裡是純邏輯：輸入請求、回傳狀態碼與 JSON，Firestore 和 LINE 由 deps 提供，方便測試。
 *
 * 公開（不需登入，CDN 可快取 5 分鐘）：GET /api/config、GET /api/funds、GET /api/funds/:code、GET /api/focus
 * 需要 ID token（Authorization: Bearer <LIFF ID token>，不快取）：GET /api/me、PUT /api/me/subs、POST /api/me/opened、POST /api/me/share-sent、
 *   GET /api/me/cards/:code、PUT /api/me/alerts/:code、POST /api/me/alert-hits/clear
 */
import type { AppConfig } from '../core/app-config.js';
import type { NavHistory } from '../core/history.js';
import type { DistHistory } from '../core/dists.js';
import { pickDists } from '../core/trend-check.js';
import { NAME_OVERRIDES } from '../config.js';
import { buildSubscriptionLines, siblings, type Subscription } from '../core/report.js';
import { displayName, navLink, normalizeSubs, productNames, type BotData, type UserStore } from '../webhook/commands.js';
import type { VerifiedUser } from './auth.js';
import { cardAvailability, cardHeight, cardKey, cardTrend, cardTrendCode, cardView, CARD_WIDTH, type CardTrend, type CardView, type PerfLike } from '../cardgen/view.js';
import { hitSentence, MAX_ALERTS, parseThreshold, setAlerts, type Alert, type AlertHit } from '../core/alerts.js';
import { baseDateOf, nameWithCodes } from '../webhook/commands.js';
import type { FundProfile } from '../core/profile.js';
import { BADGES, SPICE_LEVELS, type FundLabel } from '../core/label.js';
import { isLiffPage, type LiffPage } from '../core/stats.js';

export interface ApiRequest {
  method: string;
  /** 不含查詢字串，例如 /api/funds/DMA100 */
  path: string;
  authorization?: string;
  body?: string;
  /** 查詢字串 */
  query?: URLSearchParams;
}

export interface ApiResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** BotData 已含 perf（snapshots/latest.perf） */
export type ApiData = BotData;

export interface ApiDeps {
  loadData(): Promise<ApiData>;
  getConfig(): Promise<AppConfig>;
  getHistory(code: string): Promise<NavHistory | undefined>;
  /** dists/{code}（績效走勢，SPEC-v2 §3.14.2）；未提供或沒有時走勢不含撥回 */
  getDists?(code: string): Promise<DistHistory | undefined>;
  users: UserStore;
  /** 第一次呼叫 /api/me 時建立 users/{id}，寫入 displayName、shortId */
  ensureUser(user: VerifiedUser): Promise<void>;
  verify(idToken: string | undefined): Promise<VerifiedUser | undefined>;
  /** 記一次 LIFF 開啟（統計） */
  recordOpen(userId: string): Promise<void>;
  /** 記一次 LIFF 頁面瀏覽（統計） */
  recordPage?(userId: string, page: LiffPage): Promise<void>;
  /** 記一次分享圖卡成功傳送（統計） */
  recordShareSent?(userId: string): Promise<void>;
  /** 到價提醒（計畫 PR 13） */
  alerts: AlertStore;
  /** 分享圖卡（計畫 PR 9）：存放在公開讀取的 Cloud Storage；沒設定 bucket 時為 undefined */
  cards?: CardStore;
  /** profiles/{code}（計畫 PR 10）：帳戶基本資料、引用的註；未提供時單檔頁不顯示 */
  getProfile?(code: string): Promise<FundProfile | undefined>;
  /** 聚焦標的的類全委標示（計畫 PR 12）；未提供時 /api/focus 回空清單、單檔頁不顯示標示 */
  focusLabels?(data: ApiData): Promise<FundLabel[]>;
  focusLabelOf?(data: ApiData, code: string): Promise<FundLabel | undefined>;
}

/** 單檔頁用的基本資料：不送 PDF 雜湊這類內部欄位 */
function profileView(p: FundProfile | undefined) {
  if (!p) return null;
  return {
    fields: p.fields,
    notes: p.notes ?? {},
    basic: p.basic ?? {},
    distRule: p.distRule ?? null,
    sourceUrl: p.sourceUrl ?? null,
    checkedAt: p.checkedAt,
  };
}

/** 單檔 API 的 history 只送最近幾筆（完整的在 trend） */
export const HISTORY_RECENT = 90;

/** 走勢用的撥回清單（SPEC-v2 §3.14.2）：自己的是空的才去讀同組淨值相同的代號（規則見 pickDists） */
async function trendDists(deps: ApiDeps, data: ApiData, code: string, group: string[]): Promise<DistHistory | undefined> {
  if (!deps.getDists) return undefined;
  const own = await deps.getDists(code);
  if (own?.baseDates.length) return own;
  const nav = data.navs[code];
  const same = group.filter((c) => c !== code && nav && data.navs[c]?.date === nav.date && data.navs[c]?.nav === nav.nav);
  const loaded = await Promise.all(same.map(async (c) => [c, await deps.getDists!(c)] as const));
  return pickDists(code, group, data.navs, { [code]: own, ...Object.fromEntries(loaded) });
}

/** 分享圖卡的一年績效圖；未滿一年、淨值還沒回補、讀取失敗或跟官網對不上時 undefined（開關不能開，圖卡照常產生） */
async function loadCardTrend(deps: ApiDeps, data: ApiData, code: string): Promise<CardTrend | undefined> {
  const c = cardTrendCode(data, code);
  if (!c) return undefined;
  const [h, d] = await Promise.all([deps.getHistory(c), trendDists(deps, data, c, siblings(data.catalog, c))]);
  return cardTrend(data.perf?.[c] as PerfLike | undefined, h, d);
}

export interface CardStore {
  /** 公開 HTTPS 網址（shareTargetPicker 的圖片必須是 LINE 抓得到的網址） */
  url(key: string): string;
  exists(key: string): Promise<boolean>;
  save(key: string, png: Buffer): Promise<void>;
  render(view: CardView): Promise<Buffer>;
}

/** alerts/{userId}、alertHits/{userId} 的讀寫；update、clearHits 要用 transaction，避免跟每日評估互相蓋掉。 */
export interface AlertStore {
  get(userId: string): Promise<Alert[]>;
  /** 讀出、套用 fn、寫回，回傳寫回的清單 */
  update(userId: string, fn: (items: Alert[]) => Alert[]): Promise<Alert[]>;
  getHits(userId: string): Promise<AlertHit[]>;
  /** 只刪指定 id 的紀錄 */
  clearHits(userId: string, ids: string[]): Promise<void>;
}

export const PUBLIC_CACHE = 'public, max-age=300';
export const PRIVATE_CACHE = 'private, no-store';
/** 請求內容上限（bytes）；server.ts 讀 body 時也用這個值 */
export const MAX_BODY = 64 * 1024;

const json = (status: number, body: unknown, cache: string): ApiResponse => ({
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache },
  body: JSON.stringify(body),
});
const error = (status: number, message: string, cache = PRIVATE_CACHE) => json(status, { error: message }, cache);

/** 一檔標的給 LIFF 的摘要。 */
export function fundSummary(data: ApiData, code: string) {
  const f = data.catalog.funds.get(code)!;
  const nav = data.navs[code];
  return {
    code,
    /** 合併列示的同組代號（例如月撥現／轉投入） */
    group: siblings(data.catalog, code),
    name: displayName(data, code),
    rawName: f.rawName,
    manager: f.manager,
    currency: f.currency,
    variant: f.variant,
    closed: f.closed,
    series: f.allSeries,
    primarySeries: f.seriesName,
    nav: nav?.nav ?? null,
    date: nav?.date ?? null,
  };
}

/**
 * 與前一筆淨值比較；歷史不到兩筆，或歷史最後一筆跟目前淨值日期對不上（例如某天紀錄寫入失敗）時為 null，
 * 避免顯示錯位的漲跌。
 */
export function navChange(h: NavHistory | undefined, date: string | undefined) {
  if (!h || h.navs.length < 2 || !date || h.dates.at(-1) !== date) return null;
  const cur = h.navs.at(-1)!;
  const prev = h.navs.at(-2)!;
  return { prevDate: h.dates.at(-2)!, prev, diff: +(cur - prev).toFixed(6), pct: +(((cur - prev) / prev) * 100).toFixed(4) };
}

/**
 * 「我的標的」的分組：跟「淨值」文字速報同一套邏輯（buildSubscriptionLines），所以 LIFF 和聊天室看到的一致。
 * 每組是一個商品；whole = 整個商品訂閱。每列都可以在編輯模式移除：單檔組拿掉訂閱，整個商品組記進 excluded
 * （比爾 2026/12/18）。整個商品組另附 excluded：已移除的標的，LIFF 列在組底下、可加回。
 */
export function myGroups(data: ApiData, sub: Subscription) {
  const lines = buildSubscriptionLines(data.catalog, data.navs, sub, { nameOverrides: NAME_OVERRIDES });
  type Row = { codes: string[]; name: string; nav: string; date: string; closed: boolean; removable: boolean };
  const groups: { name: string; whole: boolean; rows: Row[]; excluded?: { codes: string[]; name: string }[] }[] = [];
  for (const l of lines) {
    let g = groups.find((x) => x.name === l.seriesName);
    if (!g) groups.push((g = { name: l.seriesName, whole: sub.series.includes(l.seriesName), rows: [] }));
    g.rows.push({ codes: l.codes, name: l.name, nav: l.nav, date: l.date, closed: l.closed, removable: true });
  }
  for (const s of sub.series) {
    const codes = (sub.excluded?.[s] ?? []).filter((c) => data.catalog.funds.has(c));
    if (!codes.length) continue;
    let g = groups.find((x) => x.name === s);
    // 整個商品裡的標的都移除了：組還在（可加回、可取消整個商品）
    if (!g) groups.push((g = { name: s, whole: true, rows: [] }));
    const heads = [...new Set(codes.map((c) => siblings(data.catalog, c)[0]))];
    g.excluded = heads.map((h) => ({ codes: siblings(data.catalog, h).filter((c) => codes.includes(c)), name: displayName(data, h) }));
  }
  return groups;
}

/** LIFF 用的提醒清單（每日評估用的 checkedDate 等內部欄位不送出）。 */
const alertView = (items: Alert[]) => items.map((a) => ({ code: a.code, type: a.type, threshold: a.threshold, armed: a.armed }));

/** 未讀的提醒紀錄，附一句完整句子（不含 emoji，LIFF 直接顯示）。 */
export const hitView = (data: ApiData, hits: AlertHit[]) => hits.map((h) => ({ id: h.id, code: h.code, type: h.type, navDate: h.navDate, text: hitSentence(h, nameWithCodes(data, h.code)) }));

async function meBody(deps: ApiDeps, userId: string, data: ApiData, sub: Subscription) {
  const [alerts, hits] = await Promise.all([deps.alerts.get(userId), deps.alerts.getHits(userId)]);
  return {
    codes: sub.codes,
    series: sub.series,
    placement: sub.placement ?? {},
    excluded: sub.excluded ?? {},
    groups: myGroups(data, sub),
    alerts: alertView(alerts),
    hits: hitView(data, hits),
  };
}

/** PUT /api/me/alerts/:code 的內容：{ above: number|null, below: number|null } */
function parseAlertSetting(body: string | undefined) {
  try {
    const o = JSON.parse(body ?? '');
    const above = parseThreshold(o?.above ?? null);
    const below = parseThreshold(o?.below ?? null);
    if (above === undefined || below === undefined) return undefined;
    return { above, below };
  } catch {
    return undefined;
  }
}

function parsePage(body: string | undefined): LiffPage | undefined {
  try {
    const p = JSON.parse(body ?? '')?.page;
    return isLiffPage(p) ? p : undefined;
  } catch {
    return undefined;
  }
}

function parseIds(body: string | undefined): string[] | undefined {
  try {
    const ids = JSON.parse(body ?? '')?.ids;
    return Array.isArray(ids) && ids.length <= 100 && ids.every((x) => typeof x === 'string') ? ids : undefined;
  } catch {
    return undefined;
  }
}

function parseSubs(body: string | undefined): Subscription | undefined {
  try {
    const o = JSON.parse(body ?? '');
    const strs = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : undefined);
    const codes = strs(o?.codes);
    const series = strs(o?.series);
    const placement = o?.placement ?? {};
    if (!codes || !series || typeof placement !== 'object' || Array.isArray(placement)) return undefined;
    if (!Object.values(placement).every((v) => typeof v === 'string')) return undefined;
    const excluded = o?.excluded ?? {};
    if (typeof excluded !== 'object' || Array.isArray(excluded) || !Object.values(excluded).every((v) => strs(v))) return undefined;
    return { codes, series, placement: placement as Record<string, string>, excluded: excluded as Record<string, string[]> };
  } catch {
    return undefined;
  }
}

export async function handleApi(req: ApiRequest, deps: ApiDeps): Promise<ApiResponse> {
  const path = req.path.replace(/\/+$/, '');
  const method = req.method.toUpperCase();

  // ── 公開資料 ──
  if (path === '/api/config' && method === 'GET') {
    const c = await deps.getConfig();
    return json(200, { disclaimers: c.disclaimers, perfPeriods: c.perfPeriods, liffId: c.liffId ?? null }, PUBLIC_CACHE);
  }
  if (path === '/api/funds' && method === 'GET') {
    const data = await deps.loadData();
    return json(
      200,
      {
        funds: [...data.catalog.funds.keys()].map((c) => fundSummary(data, c)),
        series: data.catalog.series.map((s) => ({ name: s.name, complete: s.complete, codes: s.codes })),
      },
      PUBLIC_CACHE,
    );
  }
  if (path === '/api/focus' && method === 'GET') {
    const data = await deps.loadData();
    const labels = deps.focusLabels ? await deps.focusLabels(data) : [];
    const reportDate = labels.map((l) => l.reportDate).sort().at(-1) ?? null;
    return json(
      200,
      {
        reportDate,
        labels,
        badges: BADGES,
        spiceLevels: SPICE_LEVELS.map((l) => ({ spice: l.spice, max: Number.isFinite(l.max) ? l.max : null })),
      },
      PUBLIC_CACHE,
    );
  }
  const m = /^\/api\/funds\/(DMA\d{3})$/i.exec(path);
  if (m && method === 'GET') {
    const code = m[1].toUpperCase();
    const data = await deps.loadData();
    if (!data.catalog.funds.has(code)) return error(404, '找不到這檔標的', PUBLIC_CACHE);
    const group = siblings(data.catalog, code);
    const [h, profile, label, dists] = await Promise.all([
      deps.getHistory(code),
      deps.getProfile?.(code).catch(() => undefined),
      deps.focusLabelOf?.(data, code).catch(() => undefined),
      trendDists(deps, data, code, group).catch(() => undefined),
    ]);
    return json(
      200,
      {
        ...fundSummary(data, code),
        /** 同組各代號的撥回方式，單檔頁切換器用 */
        variants: group.map((c) => ({ code: c, variant: data.catalog.funds.get(c)!.variant })),
        /** 同組各代號的績效（每個撥回方式各一筆，SPEC §2.1）；單檔頁數字不同時才顯示切換器 */
        perfs: Object.fromEntries(group.map((c) => [c, data.perf?.[c] ?? null])),
        products: productNames(data, group[0]),
        navUrl: navLink(data, code),
        change: navChange(h, data.navs[code]?.date),
        // 由新到舊，只送最近 HISTORY_RECENT 筆（單檔頁淨值紀錄摘要）；完整淨值在 trend（SPEC-v2 §3.14.4）
        history: h ? h.dates.slice(-HISTORY_RECENT).map((d, i, a) => ({ date: d, nav: h.navs[h.dates.length - a.length + i] })).reverse() : [],
        /** 績效走勢（SPEC-v2 §3.14.4）：成立以來每日淨值（由舊到新）與撥回；前端依區間算含／不含撥回 */
        trend: {
          dates: h?.dates ?? [],
          navs: h?.navs ?? [],
          dists: dists ? dists.baseDates.map((d, i) => ({ baseDate: d, payDate: dists.payDates?.[i] ?? null, amount: dists.amounts[i] })) : [],
        },
        perf: data.perf?.[code] ?? null,
        /** 風險報酬等級（帳戶頁或投資帳戶介紹 PDF），沒有時 null */
        rr: data.profileIndex?.[code]?.rr ?? profile?.rr ?? null,
        /** 撥回基準日規則與下一次日期（同組第一個有撥回的代號），累積型或還沒資料時 null */
        baseDate: baseDateOf(data, code) ?? null,
        profile: profileView(profile),
        /** 聚焦標的的類全委標示；不是聚焦帳戶時 null（單檔頁把帳戶基本資料顯示成一般卡片） */
        label: label ?? null,
      },
      PUBLIC_CACHE,
    );
  }

  // ── 個人資料：一律要 ID token，不快取 ──
  if (path === '/api/me' || path.startsWith('/api/me/')) {
    const token = /^Bearer\s+(.+)$/i.exec(req.authorization ?? '')?.[1];
    const user = await deps.verify(token);
    if (!user) return error(401, '請重新開啟頁面登入');

    if (path === '/api/me' && method === 'GET') {
      await deps.ensureUser(user);
      const [sub, data] = await Promise.all([deps.users.getSubs(user.userId), deps.loadData()]);
      return json(200, await meBody(deps, user.userId, data, sub), PRIVATE_CACHE);
    }
    if (path === '/api/me/subs' && method === 'PUT') {
      if (Buffer.byteLength(req.body ?? '', 'utf8') > MAX_BODY) return error(413, '資料太大');
      const input = parseSubs(req.body);
      if (!input) return error(400, '格式不對：需要 { codes: string[], series: string[], placement?: { 代號: 商品 }, excluded?: { 商品: 代號[] } }');
      const data = await deps.loadData();
      const sub = normalizeSubs(data, input);
      await deps.users.setSubs(user.userId, sub);
      return json(200, await meBody(deps, user.userId, data, sub), PRIVATE_CACHE);
    }
    const alert = /^\/api\/me\/alerts\/(DMA\d{3})$/i.exec(path);
    if (alert && method === 'PUT') {
      const data = await deps.loadData();
      const raw = alert[1].toUpperCase();
      if (!data.catalog.funds.has(raw)) return error(404, '找不到這檔標的');
      const setting = parseAlertSetting(req.body);
      if (!setting) return error(400, '門檻要是大於 0 的數字，最多 4 位小數');
      if (setting.above != null && setting.below != null && setting.above <= setting.below)
        return error(400, '「高於」要比「低於」大');
      // 月撥現／轉投入同一個淨值，提醒一律存在組頭，同一檔不會有兩份
      const code = siblings(data.catalog, raw)[0];
      let tooMany = false;
      const items = await deps.alerts.update(user.userId, (cur) => {
        // transaction 衝突時會重跑這個函式，每次都要重新判斷
        tooMany = false;
        const next = setAlerts(cur, code, setting);
        if (next.length > MAX_ALERTS && next.length > cur.length) {
          tooMany = true;
          return cur;
        }
        return next;
      });
      if (tooMany) return error(400, `提醒最多 ${MAX_ALERTS} 條，請先刪掉其他標的的提醒`);
      return json(200, { alerts: alertView(items) }, PRIVATE_CACHE);
    }
    // 用 POST 不用 DELETE：DELETE 帶 body 經過 Firebase Hosting 轉 Cloud Run 不一定送得到
    if (path === '/api/me/alert-hits/clear' && method === 'POST') {
      const ids = parseIds(req.body);
      if (!ids) return error(400, '格式不對：需要 { ids: string[] }');
      await deps.alerts.clearHits(user.userId, ids);
      return { status: 204, headers: { 'Cache-Control': PRIVATE_CACHE }, body: '' };
    }
    const card = /^\/api\/me\/cards\/(DMA\d{3})$/i.exec(path);
    if (card && method === 'GET') {
      if (!deps.cards) return error(503, '分享圖卡還沒設定好');
      const code = card[1].toUpperCase();
      const data = await deps.loadData();
      if (!data.catalog.funds.has(code)) return error(404, '找不到這檔標的');
      const trend = await loadCardTrend(deps, data, code).catch(() => undefined);
      const available = cardAvailability(data, code, trend);
      // 撥回、一年報酬預設打開，績效圖預設關閉（要明確帶 trend=1）；沒資料的部分不印
      const on = (k: string) => req.query?.get(k) !== '0';
      const view = cardView(data, code, { dist: on('dist') && available.dist, perf: on('perf') && available.perf, trend: req.query?.get('trend') === '1' }, trend);
      if (!view) return error(404, '這檔今天沒有淨值，暫時不能產生圖卡');
      const key = cardKey(view);
      if (!(await deps.cards.exists(key))) await deps.cards.save(key, await deps.cards.render(view));
      return json(200, { url: deps.cards.url(key), available, width: CARD_WIDTH, height: cardHeight(view) }, PRIVATE_CACHE);
    }
    if (path === '/api/me/opened' && method === 'POST') {
      await deps.recordOpen(user.userId);
      return { status: 204, headers: { 'Cache-Control': PRIVATE_CACHE }, body: '' };
    }
    if (path === '/api/me/share-sent' && method === 'POST') {
      await deps.recordShareSent?.(user.userId);
      return { status: 204, headers: { 'Cache-Control': PRIVATE_CACHE }, body: '' };
    }
    if (path === '/api/me/page' && method === 'POST') {
      const page = parsePage(req.body);
      if (!page) return error(400, '格式不對：需要 { page }');
      await deps.recordPage?.(user.userId, page);
      return { status: 204, headers: { 'Cache-Control': PRIVATE_CACHE }, body: '' };
    }
  }
  return error(404, '找不到這個 API');
}
