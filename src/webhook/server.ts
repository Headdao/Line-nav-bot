/**
 * LINE webhook（Cloud Run service）。輕量：不含爬蟲，只讀 Firestore。
 *
 * 環境變數：LINE_CHANNEL_SECRET、LINE_CHANNEL_ACCESS_TOKEN（Secret Manager）、ADMIN_USER_ID、PORT、
 *   LINK_BASE_URL（短網址網域，例如 https://n.example.com；GET /DMA100 會轉到官網淨值頁）
 */
import { createServer } from 'node:http';
import { Firestore } from '@google-cloud/firestore';
import { catalogFromJSON } from '../core/report.js';
import type { NavPoint } from '../core/types.js';
import { classifyPostback, classifyText, parseStatsCommand, type Command } from '../core/stats.js';
import { publicNavUrl } from '../scraper/fetch.js';
import { shortLinkCode } from './short-link.js';
import { verifySignature } from './signature.js';
import { statsStore } from './stats-store.js';
import { handlePostback, handleText, welcome, type BotData, type OutMessage, type UserStore } from './commands.js';

const secret = process.env.LINE_CHANNEL_SECRET ?? '';
const token = process.env.LINE_CHANNEL_ACCESS_TOKEN ?? '';
const adminUserId = process.env.ADMIN_USER_ID ?? '';
const linkBase = process.env.LINK_BASE_URL || undefined;
const db = new Firestore({ ignoreUndefinedProperties: true });
const stats = statsStore(db, token);

// 快照快取 60 秒，避免每則訊息都讀 Firestore
let cache: { at: number; data: BotData } | undefined;
async function loadData(): Promise<BotData> {
  if (cache && Date.now() - cache.at < 60_000) return cache.data;
  const s = await db.doc('snapshots/latest').get();
  const data: BotData = {
    catalog: catalogFromJSON(s.get('catalog')),
    navs: (s.get('funds') as Record<string, NavPoint> | undefined) ?? {},
    linkBase,
  };
  cache = { at: Date.now(), data };
  return data;
}

const users: UserStore = {
  async getSubs(userId) {
    const s = await db.doc(`users/${userId}`).get();
    return {
      codes: (s.get('codes') as string[] | undefined) ?? [],
      series: (s.get('series') as string[] | undefined) ?? [],
      placement: (s.get('placement') as Record<string, string> | undefined) ?? {},
    };
  },
  async setSubs(userId, sub) {
    await db.doc(`users/${userId}`).set({ ...sub, updatedAt: new Date().toISOString() }, { merge: true });
  },
};

async function reply(replyToken: string, messages: OutMessage[]) {
  if (!messages.length) return;
  const res = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ replyToken, messages: messages.slice(0, 5) }),
  });
  if (!res.ok) console.error('reply failed', res.status, await res.text());
}

async function handleEvent(ev: any) {
  const userId: string | undefined = ev.source?.userId;
  if (ev.type === 'unfollow') return stats.recordFollow(false);
  if (!userId || !ev.replyToken) return;
  const data = await loadData();
  let out: OutMessage[] = [];
  let cmd: Command | undefined;
  if (ev.type === 'follow') {
    out = welcome(data);
  } else if (ev.type === 'message' && ev.message?.type === 'text') {
    const msg: string = ev.message.text;
    const days = parseStatsCommand(msg);
    // 「統計」只回覆給管理者；其他人照一般指令處理
    if (days && adminUserId && userId === adminUserId) {
      out = [{ type: 'text', text: (await stats.report(days, data, adminUserId)).slice(0, 5000) }];
    } else {
      out = await handleText(msg, userId, data, users);
      cmd = classifyText(msg) ?? 'other';
    }
  } else if (ev.type === 'postback') {
    const pb: string = ev.postback?.data ?? '';
    out = await handlePostback(pb, userId, data, users);
    cmd = classifyPostback(pb);
  }
  await reply(ev.replyToken, out);
  // 先回覆再記錄，統計不拖慢回應
  if (ev.type === 'follow') await stats.recordFollow(true);
  if (cmd) await stats.record(userId, cmd);
}

createServer(async (req, res) => {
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
