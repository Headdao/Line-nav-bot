/**
 * Rich Menu 建立與切換的純邏輯（deploy/rich-menu.sh → scripts/rich-menu.ts）。
 * LINE Messaging API：https://developers.line.biz/en/reference/messaging-api/#rich-menu
 */
export const MENU_NAME = 'v2-four-cell';

export interface RichMenuInfo {
  richMenuId: string;
  name: string;
}

/** 把 rich-menu.json 的 {LIFF_ID} 換成實際 LIFF ID，並檢查四格都在、尺寸正確。 */
export function buildMenu(template: string, liffId: string): any {
  if (!/^\d+-\w+$/.test(liffId)) throw new Error(`LIFF_ID 格式不對：${liffId}`);
  const menu = JSON.parse(template.replaceAll('{LIFF_ID}', liffId));
  if (menu.size?.width !== 2500 || menu.size?.height !== 843) throw new Error('選單尺寸必須是 2500×843');
  if (menu.areas?.length !== 4) throw new Error('選單必須是四格');
  if (JSON.stringify(menu).includes('{LIFF_ID}')) throw new Error('還有沒替換的 {LIFF_ID}');
  return menu;
}

export type Mode = 'test' | 'launch';

export interface Step {
  /** 給人看的說明 */
  say: string;
  method: 'POST' | 'DELETE';
  path: string;
}

/**
 * 建立新選單之後要做的事。
 * - test：只綁給管理者；刪掉同名的舊測試選單（不是目前預設的那個），重跑不會越積越多。
 * - launch：設為所有人的預設；解除管理者的個人綁定（不然他看到的還是測試綁定）；刪掉其他所有用 API 建的選單。
 *   OA Manager 後台手動設定的 v1 選單不在 API 清單裡，API 預設選單會蓋過它。
 */
export function planSteps(mode: Mode, newId: string, existing: RichMenuInfo[], defaultId: string | undefined, adminUserId: string | undefined): Step[] {
  const steps: Step[] = [];
  if (mode === 'test') {
    if (!adminUserId) throw new Error('test 模式需要 ADMIN_USER_ID');
    steps.push({ say: '綁定給管理者', method: 'POST', path: `/v2/bot/user/${adminUserId}/richmenu/${newId}` });
    for (const m of existing) {
      if (m.richMenuId !== newId && m.name === MENU_NAME && m.richMenuId !== defaultId) {
        steps.push({ say: `刪除舊的測試選單 ${m.richMenuId}`, method: 'DELETE', path: `/v2/bot/richmenu/${m.richMenuId}` });
      }
    }
  } else {
    steps.push({ say: '設為所有人的預設選單', method: 'POST', path: `/v2/bot/user/all/richmenu/${newId}` });
    if (adminUserId) steps.push({ say: '解除管理者的測試綁定', method: 'DELETE', path: `/v2/bot/user/${adminUserId}/richmenu` });
    for (const m of existing) {
      if (m.richMenuId !== newId) steps.push({ say: `刪除舊選單 ${m.name}（${m.richMenuId}）`, method: 'DELETE', path: `/v2/bot/richmenu/${m.richMenuId}` });
    }
  }
  return steps;
}
