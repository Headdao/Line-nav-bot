import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildMenu, defaultMenuId, LineApiError, MENU_NAME, planSteps } from '../scripts/rich-menu-lib.js';
import { DEFAULT_APP_CONFIG, resolveAppConfig } from '../src/core/app-config.js';
import { formatStats } from '../src/core/stats.js';
import { WELCOME_V2, welcome } from '../src/webhook/commands.js';
import { buildCatalog } from '../src/core/report.js';

const asset = (f: string) => new URL(`../assets/rich-menu/${f}`, import.meta.url);
const template = readFileSync(asset('rich-menu.json'), 'utf8');

describe('rich menu', () => {
  it('builds four cells: 淨值 message + three LIFF paths', () => {
    const m = buildMenu(template, '2013230733-FeEiBPhA');
    expect(m.name).toBe(MENU_NAME);
    expect(m.selected).toBe(true);
    expect(m.areas.map((a: any) => a.action.label)).toEqual(['查詢淨值', '我的標的', '搜尋訂閱', '聚焦標的']);
    expect(m.areas[0].action).toMatchObject({ type: 'message', text: '淨值' });
    expect(m.areas.slice(1).map((a: any) => a.action.uri)).toEqual([
      'https://liff.line.me/2013230733-FeEiBPhA/',
      'https://liff.line.me/2013230733-FeEiBPhA/search',
      'https://liff.line.me/2013230733-FeEiBPhA/focus',
    ]);
    // 四格剛好鋪滿 2500 寬、不重疊
    expect(m.areas.map((a: any) => a.bounds.x)).toEqual([0, 625, 1250, 1875]);
    expect(m.areas.every((a: any) => a.bounds.width === 625 && a.bounds.height === 843)).toBe(true);
    expect(() => buildMenu(template, 'bad id')).toThrow(/LIFF_ID/);
  });

  it('ships a 2500×843 PNG under 1MB', () => {
    const png = readFileSync(asset('menu.png'));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([2500, 843]);
    expect(png.length).toBeLessThan(1024 * 1024);
  });

  it('test mode links only the admin and cleans old test menus, never the default', () => {
    const existing = [
      { richMenuId: 'new', name: MENU_NAME },
      { richMenuId: 'oldTest', name: MENU_NAME },
      { richMenuId: 'def', name: MENU_NAME },
      { richMenuId: 'other', name: 'something-else' },
    ];
    const steps = planSteps('test', 'new', existing, 'def', 'Uadmin');
    expect(steps.map((s) => `${s.method} ${s.path}`)).toEqual(['POST /v2/bot/user/Uadmin/richmenu/new', 'DELETE /v2/bot/richmenu/oldTest']);
    expect(steps.some((s) => s.path.includes('/user/all/'))).toBe(false);
    expect(() => planSteps('test', 'new', [], undefined, undefined)).toThrow(/ADMIN_USER_ID/);
  });

  it('launch mode sets the default, unlinks the admin and deletes every other API menu', () => {
    const steps = planSteps('launch', 'new', [{ richMenuId: 'new', name: MENU_NAME }, { richMenuId: 'a', name: 'x' }], undefined, 'Uadmin');
    expect(steps.map((s) => `${s.method} ${s.path}`)).toEqual([
      'POST /v2/bot/user/all/richmenu/new',
      'DELETE /v2/bot/user/Uadmin/richmenu',
      'DELETE /v2/bot/richmenu/a',
    ]);
    // 管理者已沒有個人綁定時（404）不中斷
    expect(steps[1].ok404).toBe(true);
    expect(steps.filter((s) => s.ok404).length).toBe(1);
  });

  it('treats only 404 as "no default menu"; other errors abort', async () => {
    expect(await defaultMenuId(async () => ({ richMenuId: 'def' }))).toBe('def');
    expect(
      await defaultMenuId(async () => {
        throw new LineApiError(404, 'not found');
      }),
    ).toBeUndefined();
    await expect(
      defaultMenuId(async () => {
        throw new LineApiError(500, 'server error');
      }),
    ).rejects.toThrow('server error');
    await expect(
      defaultMenuId(async () => {
        throw new Error('timeout');
      }),
    ).rejects.toThrow('timeout');
  });
});

describe('v2 welcome switch', () => {
  const data = { catalog: buildCatalog([], []), navs: {} };

  it('keeps the v1 welcome until config/app.v2Launched is true', () => {
    expect(DEFAULT_APP_CONFIG.v2Launched).toBe(false);
    expect(resolveAppConfig({ v2Launched: 'true' }).v2Launched).toBe(false);
    expect(resolveAppConfig({ v2Launched: true }).v2Launched).toBe(true);
    expect(welcome(data)[0].text).not.toContain('聚焦標的');
    const v2 = welcome(data, true)[0].text;
    expect(v2).toBe(WELCOME_V2);
    for (const label of ['查詢淨值', '我的標的', '搜尋訂閱', '聚焦標的']) expect(v2).toContain(`「${label}」`);
    expect(v2).not.toMatch(/https?:\/\/|liff/i);
    expect(v2).not.toMatch(/個人整理|非官方/);
  });
});

describe('stats', () => {
  it('always shows the LIFF open line, even at zero', () => {
    const text = formatStats({ days: 1, dates: ['2026-12-16'], docs: [{}], topSubs: [], names: {} } as any);
    expect(text).toContain('LIFF 開啟：0 次／0 人');
  });
});
