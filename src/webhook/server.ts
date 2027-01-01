/**
 * LINE webhook（Cloud Run service）。輕量：不含爬蟲，只讀 Firestore。
 *
 * 環境變數：LINE_CHANNEL_SECRET、LINE_CHANNEL_ACCESS_TOKEN（Secret Manager）、ADMIN_USER_ID、PORT、
 *   LINK_BASE_URL（短網址網域，例如 https://n.example.com；GET /DMA100 會轉到官網淨值頁）、
 *   LINE_LOGIN_CHANNEL_ID（LIFF 所在的 LINE Login Channel ID，驗證 ID token 用；未設定時 /api/me* 一律 401）
 *
 * 路由：/api/** 給 LIFF（src/api，ID token 驗證）；POST 其他路徑是 LINE webhook（簽章驗證）；GET 其他路徑是短網址。
 */
import { createServer } from 'node:http';
import { Firestore } from '@google-cloud/firestore';
import { handleApi, MAX_BODY, PRIVATE_CACHE, type ApiData } from '../api/api.js';
import { idTokenVerifier, type VerifiedUser } from '../api/auth.js';
import { makeShortId, userPatch } from '../api/users.js';
import { readBody } from '../api/body.js';
import { resolveAppConfig, type AppConfig } from '../core/app-config.js';
import type { NavHistory } from '../core/history.js';
import type { DistHistory } from '../core/dists.js';
import { catalogFromJSON } from '../core/report.js';
import type { NavPoint } from '../core/types.js';
import { classifyPostback, classifyText, parseStatsCommand, type Command } from '../core/stats.js';
import { publicNavUrl } from '../scraper/fetch.js';
import { shortLinkCode } from './short-link.js';
import { verifySignature } from './signature.js';
import { statsStore } from './stats-store.js';
import { cardStore } from '../cardgen/store.js';
import { firestoreAlertStore } from './alert-store.js';
import { findByName, handlePostback, handleText, welcome, withAlertHits, type BotData, type OutMessage, type UserStore } from './commands.js';
import { handleBaseDateCommand, parseBaseDateCommand } from './base-date.js';
import { firestoreProfiles } from '../job/profile-store.js';
import { firestoreMonthly } from '../job/monthly-store.js';
import { focusLabelOf, focusLabels, type FocusStore } from '../api/focus.js';
import { taipeiNow } from '../core/calendar.js';
import type { ProfileIndexEntry } from '../job/profiles.js';

const secret = process.env.LINE_CHANNEL_SECRET ?? '';
const token = process.env.LINE_CHANNEL_ACCESS_TOKEN ?? '';
const adminUserId = process.env.ADMIN_USER_ID ?? '';
const linkBase = process.env.LINK_BASE_URL || undefined;
const db = new Firestore({ ignoreUndefinedProperties: true });
const stats = statsStore(db, token);
const cards = process.env.CARDS_BUCKET ? cardStore(process.env.CARDS_BUCKET) : undefined;
const alerts = firestoreAlertStore(db);
const profiles = firestoreProfiles(db);
const monthly = firestoreMonthly(db);
const focusStore: FocusStore = {
  getFocus: monthly.getFocus,
  getMonthly: monthly.getMonthly,
  getOverrides: monthly.getOverrides,
  getProfiles: profiles.getProfiles,
};

// 設定快取 60 秒
let configCache: { at: number; config: AppConfig } | undefined;
async function getConfig(): Promise<AppConfig> {
  if (configCache && Date.now() - configCache.at < 60_000) return configCache.config;
  try {
    const config = resolveAppConfig((await db.doc('config/app').get()).data());
    configCache = { at: Date.now(), config };
    return config;
  } catch (e) {
    // 暫時讀不到：有舊的就繼續用舊的，沒有才用預設值；都不寫進快取，下一個請求會再試
    console.warn('讀取 config/app 失敗', e);
    return configCache?.config ?? resolveAppConfig(undefined);
  }
}

// 快照快取 60 秒，避免每則訊息都讀 Firestore
let cache: { at: number; data: ApiData } | undefined;
async function loadData(): Promise<ApiData> {
  if (cache && Date.now() - cache.at < 60_000) return cache.data;
  const [s, config] = await Promise.all([db.doc('snapshots/latest').get(), getConfig()]);
  const data: ApiData = {
    catalog: catalogFromJSON(s.get('catalog')),
    navs: (s.get('funds') as Record<string, NavPoint> | undefined) ?? {},
    linkBase,
    footer: config.disclaimers.report,
    perf: s.get('perf') as Record<string, unknown> | undefined,
    perfPeriods: config.perfPeriods,
    profileIndex: s.get('profileIndex') as Record<string, ProfileIndexEntry> | undefined,
    focusIndex: s.get('focusIndex') as ApiData['focusIndex'],
  };
  cache = { at: Date.now(), data };
  return data;
}

const verify = idTokenVerifier(process.env.LINE_LOGIN_CHANNEL_ID);

const users: UserStore = {
  async getSubs(userId) {
    const s = await db.doc(`users/${userId}`).get();
    return {
      codes: (s.get('codes') as string[] | undefined) ?? [],
      series: (s.get('series') as string[] | undefined) ?? [],
      placement: (s.get('placement') as Record<string, string> | undefined) ?? {},
      excluded: (s.get('excluded') as Record<string, string[]> | undefined) ?? {},
    };
  },
  async setSubs(userId, sub) {
    // 這五欄整欄取代（取消的 placement、加回的 excluded 會真的刪掉），displayName、shortId 等其他欄位保留
    await db
      .doc(`users/${userId}`)
      .set(
        { codes: sub.codes, series: sub.series, placement: sub.placement ?? {}, excluded: sub.excluded ?? {}, updatedAt: new Date().toISOString() },
        { mergeFields: ['codes', 'series', 'placement', 'excluded', 'updatedAt'] },
      );
  },
};

/** 第一次由 LIFF 進來時補 displayName、shortId（6 碼、全站唯一）、createdAt；已有的欄位不覆寫。 */
async function ensureUser(u: VerifiedUser) {
  const ref = db.doc(`users/${u.userId}`);
  const s = await ref.get();
  const patch = userPatch({ exists: s.exists, displayName: s.get('displayName'), shortId: s.get('shortId') }, u, new Date().toISOString());
  if (!patch) return;
  const fields: Record<string, string> = { ...patch.fields };
  if (patch.needsShortId) {
    for (let i = 0; i < 5; i++) {
      const id = makeShortId();
      if ((await db.collection('users').where('shortId', '==', id).limit(1).get()).empty) {
        fields.shortId = id;
        break;
      }
    }
  }
  if (Object.keys(fields).length) await ref.set(fields, { merge: true });
}

/** 回覆成功回傳 true（到價提醒要等 reply 成功才清除）。 */
async function reply(replyToken: string, messages: OutMessage[]): Promise<boolean> {
  if (!messages.length) return true;
  const res = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ replyToken, messages: messages.slice(0, 5) }),
  });
  if (!res.ok) console.error('reply failed', res.status, await res.text());
  return res.ok;
}

async function handleEvent(ev: any) {
  const userId: string | undefined = ev.source?.userId;
  if (ev.type === 'unfollow') return stats.recordFollow(false);
  if (!userId || !ev.replyToken) return;
  const data = await loadData();
  let out: OutMessage[] = [];
  let cmd: Command | undefined;
  let otherText: string | undefined;
  let shownHits: string[] = [];
  if (ev.type === 'follow') {
    out = welcome(data, (await getConfig()).v2Launched);
  } else if (ev.type === 'message' && ev.message?.type === 'text') {
    const msg: string = ev.message.text;
    const days = parseStatsCommand(msg);
    const baseCmd = parseBaseDateCommand(msg);
    const isAdmin = !!adminUserId && userId === adminUserId;
    // 「統計」「基準日 DMA118 …」只回覆給管理者；其他人照一般指令處理
    if (days && isAdmin) {
      out = [{ type: 'text', text: (await stats.report(days, data, adminUserId)).slice(0, 5000) }];
    } else if (baseCmd && isAdmin) {
      out = [{ type: 'text', text: await handleBaseDateCommand(baseCmd, data, profiles, taipeiNow().date) }];
      cache = undefined;
    } else {
      out = await handleText(msg, userId, data, users);
      cmd = classifyText(msg) ?? 'other';
      // 直接打帳戶簡稱也算「查代號」，不記進「其他」
      if (cmd === 'other' && findByName(data, msg).length) cmd = 'query';
      if (cmd === 'other') otherText = msg;
      // 到價提醒（SPEC §3.6）：只有「淨值」、只有有命中時，速報前多一則
      if (cmd === 'nav') {
        const hits = await alerts.getHits(userId).catch((e) => (console.warn('讀取到價提醒失敗', e), []));
        out = withAlertHits(out, hits, data);
        shownHits = hits.map((h) => h.id);
      }
    }
  } else if (ev.type === 'postback') {
    const pb: string = ev.postback?.data ?? '';
    out = await handlePostback(pb, userId, data, users);
    cmd = classifyPostback(pb);
  }
  const ok = await reply(ev.replyToken, out);
  // reply 成功後才清除，送失敗下次打「淨值」或開 LIFF 還看得到
  if (ok && shownHits.length) await alerts.clearHits(userId, shownHits).catch((e) => console.warn('清除到價提醒失敗', e));
  // 先回覆再記錄，統計不拖慢回應
  if (ev.type === 'follow') await stats.recordFollow(true);
  if (cmd) await stats.record(userId, cmd, otherText);
}

createServer(async (req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/api' || path.startsWith('/api/')) {
    try {
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
      const body = hasBody ? await readBody(req, MAX_BODY) : undefined;
      if (hasBody && body === undefined) {
        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': PRIVATE_CACHE }).end('{"error":"資料太大"}');
        return;
      }
      const r = await handleApi(
        { method: req.method ?? 'GET', path, authorization: req.headers.authorization, body, query: new URL(req.url ?? '/', 'http://x').searchParams },
        {
          loadData,
          getConfig,
          getHistory: async (code) => (await db.doc(`history/${code}`).get()).data() as NavHistory | undefined,
          getDists: async (code) => (await db.doc(`dists/${code}`).get()).data() as DistHistory | undefined,
          getProfile: profiles.getProfile,
          focusLabels: (data) => focusLabels(focusStore, data.catalog),
          focusLabelOf: (data, code) => focusLabelOf(focusStore, data.catalog, code),
          users,
          verify,
          ensureUser,
          recordOpen: (userId) => stats.record(userId, 'liff'),
          recordPage: (userId, page) => stats.recordPage(userId, page),
          recordShareSent: (userId) => stats.recordShareSent(userId),
          cards,
          alerts,
        },
      );
      res.writeHead(r.status, r.headers).end(r.body);
    } catch (e) {
      console.error(e);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' }).end('{"error":"伺服器錯誤"}');
    }
    return;
  }
  if (req.method !== 'POST') {
    // 短網址：GET /DMA100 → 302 到官網淨值頁
    const code = shortLinkCode(req.url ?? '');
    if (code) res.writeHead(302, { Location: publicNavUrl(code), 'Cache-Control': 'public, max-age=86400' }).end();
    else res.writeHead(200).end('ok');
    return;
  }
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = Buffer.concat(chunks).toString('utf8');
  if (!verifySignature(body, req.headers['x-line-signature'] as string | undefined, secret)) {
    res.writeHead(401).end();
    return;
  }
  const events = (JSON.parse(body).events ?? []) as any[];
  try {
    await Promise.all(events.map(handleEvent));
  } catch (e) {
    console.error(e);
  }
  res.writeHead(200).end();
}).listen(Number(process.env.PORT ?? 8080));
