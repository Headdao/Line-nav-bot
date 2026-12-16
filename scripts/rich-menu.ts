/**
 * 建立四格 Rich Menu 並上傳圖片，再依模式綁定（計畫 PR 8／PR 13）。
 *   npx tsx scripts/rich-menu.ts test     只綁給管理者測試
 *   npx tsx scripts/rich-menu.ts launch   設為所有人的預設，刪除其他 API 選單（正式上線才跑）
 * 環境變數：LINE_CHANNEL_ACCESS_TOKEN、LIFF_ID、ADMIN_USER_ID（deploy/rich-menu.sh 會幫忙帶）
 */
import { readFileSync } from 'node:fs';
import { buildMenu, planSteps, type Mode, type RichMenuInfo } from './rich-menu-lib.js';

const API = 'https://api.line.me';
const DATA_API = 'https://api-data.line.me';
const mode = process.argv[2] as Mode;
if (mode !== 'test' && mode !== 'launch') {
  console.error('用法：npx tsx scripts/rich-menu.ts test|launch');
  process.exit(1);
}
const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
const liffId = process.env.LIFF_ID;
const admin = process.env.ADMIN_USER_ID || undefined;
if (!token || !liffId) {
  console.error('需要 LINE_CHANNEL_ACCESS_TOKEN 和 LIFF_ID');
  process.exit(1);
}
const auth = { Authorization: `Bearer ${token}` };

async function call(method: string, url: string, body?: BodyInit, type = 'application/json'): Promise<any> {
  const res = await fetch(url, { method, headers: body ? { ...auth, 'Content-Type': type } : auth, body });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url.replace(/\/U[0-9a-f]{32}/, '/U…')} → ${res.status} ${text}`);
  return text ? JSON.parse(text) : {};
}

const dir = new URL('../assets/rich-menu/', import.meta.url);
const menu = buildMenu(readFileSync(new URL('rich-menu.json', dir), 'utf8'), liffId);
const png = readFileSync(new URL('menu.png', dir));
if (png.length > 1024 * 1024) throw new Error('menu.png 超過 1MB');

await call('POST', `${API}/v2/bot/richmenu/validate`, JSON.stringify(menu));
const { richMenuId } = await call('POST', `${API}/v2/bot/richmenu`, JSON.stringify(menu));
console.log(`建立選單 ${richMenuId}`);
await call('POST', `${DATA_API}/v2/bot/richmenu/${richMenuId}/content`, png, 'image/png');
console.log('上傳圖片完成');

const { richmenus } = (await call('GET', `${API}/v2/bot/richmenu/list`)) as { richmenus: RichMenuInfo[] };
const defaultId = await call('GET', `${API}/v2/bot/user/all/richmenu`).then(
  (r) => r.richMenuId as string,
  () => undefined, // 還沒有 API 預設選單時回 404
);
for (const s of planSteps(mode, richMenuId, richmenus, defaultId, admin)) {
  await call(s.method, API + s.path);
  console.log(s.say);
}
console.log(
  mode === 'test'
    ? '\n完成：只有你看得到新選單。關掉聊天室再打開，或重新進入官方帳號即可看到。'
    : '\n完成：所有人都會看到新選單。記得把 Firestore config/app.v2Launched 設成 true，新好友才會收到新版歡迎訊息。',
);
