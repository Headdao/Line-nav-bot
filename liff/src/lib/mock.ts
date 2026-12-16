import type { ApiClient } from './api';
import type { AppConfig, Me, MyGroup, Subs } from './types';

/** 本機開發（VITE_MOCK=1）和測試用的假資料，不需要 LINE 登入。 */
const DISCLAIMER =
  '資料來源：法巴人壽官網與帳戶月報，僅供參考。投資帳戶之資產撥回機制來源可能為本金，撥回率或撥回金額非固定。過去績效不代表未來。';

export const MOCK_CONFIG: AppConfig = {
  disclaimers: { report: '資料來源：法巴人壽官網，僅供參考', dist: '撥回來源可能為本金，撥回率與撥回金額非固定。', page: DISCLAIMER, share: DISCLAIMER },
  perfPeriods: ['一個月', '一年', '成立以來'],
  liffId: null,
};

const row = (codes: string[], name: string, nav: string, removable = true) => ({ codes, name, nav, date: '2026/12/12', closed: false, removable });

export function mockGroups(subs: Subs): MyGroup[] {
  const all: MyGroup[] = [
    {
      name: '豐收富利',
      whole: true,
      rows: [
        row(['DMA114', 'DMA115'], '摩根-豐收富利PLUS', '9.48', false),
        row(['DMA116', 'DMA117'], '安聯-豐收富利2 主題趨勢 PLUS', '9.38', false),
        row(['DMA118', 'DMA119'], '中信-豐收富利3 AB雙核心', '9.31', false),
      ],
    },
    { name: '價值大師', whole: false, rows: [row(['DMA128', 'DMA129'], '中信-Shiller全球多元', '9.94')] },
    { name: '鑫動100', whole: false, rows: [row(['DMA112', 'DMA113'], '貝萊德-趨勢得利', '10.12')] },
  ];
  return all
    .map((g) => ({
      ...g,
      whole: subs.series.includes(g.name),
      rows: g.rows.filter((r) => (subs.series.includes(g.name) && !r.removable) || r.codes.some((c) => subs.codes.includes(c))),
    }))
    .filter((g) => g.rows.length);
}

export function mockApi(initial: Subs = { codes: ['DMA112', 'DMA113', 'DMA128', 'DMA129'], series: ['豐收富利'], placement: {} }): ApiClient {
  let subs = initial;
  const me = (): Me => ({ ...subs, groups: mockGroups(subs) });
  return {
    config: async () => MOCK_CONFIG,
    me: async () => me(),
    putSubs: async (s) => {
      subs = s;
      return me();
    },
    opened: async () => {},
  };
}
