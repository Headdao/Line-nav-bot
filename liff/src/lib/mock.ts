import type { ApiClient } from './api';
import { ApiError } from './api';
import type { AlertHitView, AlertItem, AppConfig, CardOptions, FocusData, FundDetail, FundLabel, FundList, FundPerf, FundSummary, Me, MyGroup, Subs } from './types';

/** 本機開發（VITE_MOCK=1）和測試用的假資料，不需要 LINE 登入。 */
const DISCLAIMER =
  '資料來源：法巴人壽官網與帳戶月報，僅供參考。投資帳戶之資產撥回機制來源可能為本金且撥回率或撥回金額非固定。投資帳戶具有一定的投資風險，客戶應選擇符合其投資風險屬性之投資標的。發行或管理機構以往之投資績效不保證未來之投資收益。';

export const MOCK_CONFIG: AppConfig = {
  disclaimers: { report: DISCLAIMER, dist: '投資帳戶之資產撥回機制來源可能為本金且撥回率或撥回金額非固定。', page: DISCLAIMER, share: DISCLAIMER.replace('撥回金額非固定。', '撥回金額非固定。資產撥回比率並不代表報酬率。') },
  perfPeriods: ['一個月', '一年', '成立以來'],
  liffId: null,
};

const row = (codes: string[], name: string, nav: string) => ({ codes, name, nav, date: '2026/12/12', closed: false, removable: true });

/** 整個商品「豐收富利」的三列（只靠整個商品訂閱出現）；其他兩組是單檔訂閱 */
const WHOLE_ROWS = [
  row(['DMA114', 'DMA115'], '摩根-豐收富利PLUS', '9.48'),
  row(['DMA116', 'DMA117'], '安聯-豐收富利2 主題趨勢 PLUS', '9.38'),
  row(['DMA118', 'DMA119'], '中信-豐收富利3 AB雙核心', '9.31'),
];

export function mockGroups(subs: Subs): MyGroup[] {
  const ex = subs.excluded?.['豐收富利'] ?? [];
  const groups: MyGroup[] = [];
  if (subs.series.includes('豐收富利')) {
    const removed = WHOLE_ROWS.filter((r) => r.codes.some((c) => ex.includes(c)));
    groups.push({
      name: '豐收富利',
      whole: true,
      rows: WHOLE_ROWS.filter((r) => !removed.includes(r)),
      ...(removed.length ? { excluded: removed.map((r) => ({ codes: r.codes, name: r.name })) } : {}),
    });
  }
  const singles = [
    { name: '價值大師', rows: [row(['DMA128', 'DMA129'], '中信-Shiller全球多元', '9.94')] },
    { name: subs.placement.DMA112 ?? '鑫動100', rows: [row(['DMA112', 'DMA113'], '貝萊德-趨勢得利', '10.12')] },
  ];
  for (const g of singles) {
    const rows = g.rows.filter((r) => r.codes.some((c) => subs.codes.includes(c)));
    if (rows.length) groups.push({ name: g.name, whole: false, rows });
  }
  return groups;
}

export const MOCK_HITS: AlertHitView[] = [
  { id: 'DMA114:navBelow@2026/12/12', code: 'DMA114', type: 'navBelow', navDate: '2026/12/12', text: '摩根-豐收富利PLUS(DMA114/115) 2026/12/12 淨值 9.48，低於你設的 9.5。' },
];

export function mockApi(
  initial: Subs = { codes: ['DMA112', 'DMA113', 'DMA128', 'DMA129'], series: ['豐收富利'], placement: {} },
  init: { alerts?: AlertItem[]; hits?: AlertHitView[]; focus?: FocusData } = {},
): ApiClient {
  let subs = initial;
  let alerts: AlertItem[] = init.alerts ?? [{ code: 'DMA114', type: 'navBelow', threshold: 9.5, armed: false }];
  let hits: AlertHitView[] = init.hits ?? [];
  const me = (): Me => ({ ...subs, groups: mockGroups(subs), alerts, hits });
  return {
    config: async () => MOCK_CONFIG,
    funds: async () => MOCK_FUNDS,
    fund: async (code) => {
      const f = mockFund(code);
      return { ...f, perf: f.perfs[f.code] };
    },
    focus: async () => init.focus ?? MOCK_FOCUS,
    me: async () => me(),
    putSubs: async (s) => {
      subs = s;
      return me();
    },
    opened: async () => {},
    pageView: async () => {},
    shareSent: async () => {},
    putAlert: async (code, s) => {
      let head = code.toUpperCase();
      try {
        head = mockFund(code).group[0];
      } catch {
        /* 假資料沒有的代號就用原代號 */
      }
      if (s.above != null && s.below != null && s.above <= s.below) throw new ApiError(400, '「高於」要比「低於」大');
      const keep = alerts.filter((a) => a.code !== head);
      const mk = (type: AlertItem['type'], t: number | null): AlertItem[] => {
        if (t == null) return [];
        const cur = alerts.find((a) => a.code === head && a.type === type);
        return [cur && cur.threshold === t ? cur : { code: head, type, threshold: t, armed: true }];
      };
      alerts = [...keep, ...mk('navAbove', s.above), ...mk('navBelow', s.below)];
      return { alerts };
    },
    clearHits: async (ids) => {
      hits = hits.filter((h) => !ids.includes(h.id));
    },
    card: async (code, o) => ({
      url: mockCardUrl(code, o),
      available: { dist: code.toUpperCase() === 'DMA112', perf: code.toUpperCase() === 'DMA112', trend: code.toUpperCase() === 'DMA112' },
      width: 1080,
      height: o.trend ? 1620 : 1350,
    }),
  };
}

const perf = (asOf: string, w: number[], wo: number[], dist?: FundPerf['dist']): FundPerf => {
  const periods = ['一個月', '三個月', '六個月', '今年以來', '一年', '二年', '三年', '成立以來'];
  return { asOf, withDist: Object.fromEntries(periods.map((p, i) => [p, w[i]])), withoutDist: Object.fromEntries(periods.map((p, i) => [p, wo[i]])), dist };
};

const history = (navs: number[]) => {
  const dates = ['2026/12/12', '2026/12/11', '2026/12/10', '2026/12/09', '2026/12/08', '2026/12/05'];
  return navs.map((nav, i) => ({ date: dates[i], nav }));
};

/**
 * 走勢假資料：2023/06/26 起每個工作天一筆、每月第一個工作天撥回 0.042，最後 6 筆跟 history 一樣。
 * 只用來看畫面（本機 VITE_MOCK 與測試），數字不是真的。
 */
export function mockTrend(recent: { date: string; nav: number }[]): NonNullable<FundDetail['trend']> {
  const dates: string[] = [];
  const navs: number[] = [];
  const dists: { baseDate: string; amount: number }[] = [];
  const fmt = (d: Date) => `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
  const end = recent[recent.length - 1].date;
  let month = '';
  for (let d = new Date(Date.UTC(2023, 5, 26)), k = 0; fmt(d) < end; d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    const day = fmt(d);
    dates.push(day);
    navs.push(+(10 + 0.5 * Math.sin(k / 70) + 0.25 * Math.sin(k / 13) - k * 0.0002).toFixed(2));
    if (day.slice(0, 7) !== month) {
      if (month) dists.push({ baseDate: day, amount: 0.042 });
      month = day.slice(0, 7);
    }
    k++;
  }
  for (const r of [...recent].reverse()) {
    const i = dates.indexOf(r.date);
    if (i >= 0) navs[i] = r.nav;
    else (dates.push(r.date), navs.push(r.nav));
  }
  return { dates, navs, dists };
}

/** 單檔頁假資料：DMA112（兩個商品、月撥現和轉投入績效不同）、DMA118（績效還沒抓到）、其他代號 404。 */
export function mockFund(code: string): FundDetail {
  const c = code.toUpperCase();
  if (c === 'DMA112' || c === 'DMA113') {
    const h = history([10.12, 10.09, 10.14, 10.12, 10.08, 10.09]);
    return {
      code: c,
      group: ['DMA112', 'DMA113'],
      variants: [
        { code: 'DMA112', variant: '月撥現' },
        { code: 'DMA113', variant: '轉投入' },
      ],
      name: '貝萊德-趨勢得利',
      rawName: '貝萊德投信趨勢得利投資帳戶',
      manager: '貝萊德投信',
      currency: '美元',
      variant: c === 'DMA112' ? '月撥現' : '轉投入',
      closed: false,
      series: ['鑫動100', '好利成彰'],
      primarySeries: '鑫動100',
      nav: '10.12',
      date: '2026/12/12',
      products: ['鑫動100', '好利成彰'],
      navUrl: `https://n.headdao.tw/${c}`,
      change: { prevDate: '2026/12/11', prev: 10.09, diff: 0.03, pct: 0.2973 },
      history: h,
      trend: mockTrend(h),
      perf: null,
      perfs: {
        DMA112: perf('2026/12/11', [0.85, 1.92, 3.1, 4.25, 4.61, 15.4, 18.72, 16.3], [0.42, 0.64, 0.58, -0.48, -1.35, 4.12, 1.03, -2.2], {
          amount: 0.042,
          baseDate: '2026/11/16',
          baseNav: 10.12,
        }),
        DMA113: perf('2026/12/11', [0.85, 1.9, 3.08, 4.2, 4.58, 15.3, 18.6, 16.1], [0.85, 1.9, 3.08, 4.2, 4.58, 15.3, 18.6, 16.1]),
      },
      rr: 'RR3',
      label: MOCK_LABELS[0],
      baseDate: { code: 'DMA112', rule: '每月第一個資產評價日', next: '2027/01/04' },
      profile: {
        basic: { 受委託投資管理公司: '貝萊德證券投資信託股份有限公司', 成立日期: '2023/06/26', 經理人: '巫文慈' },
        fields: {
          投資類型: '組合型',
          投資區域: '全球',
          計價幣別: '美元',
          風險等級: 'RR3',
          投資範圍: '投資於美元計價指數股票型基金（ETF）',
          '提減（撥回）基準日或頻率': '每月第一個資產評價日',
          '每單位資產提減（撥回）金額或年率': 'NAV < 8：不撥回\n8 ≦ NAV < 10.5：5.0%\n10.5 ≦ NAV：5.5%',
          保管銀行: '華南銀行',
          投資標的管理費: '1.70% ／年（反應於投資標的單位淨值中，不另外收取）',
        },
        notes: {
          '3': {
            text: '基準日為每月第一個資產評價日，如遇非資產評價日時則順延至次一資產評價日。提減 ( 撥回 ) 投資資產機制按以下規則給付。',
            tables: [{ rows: [['適用時點', '2023 年 10 月 2 日起'], ['每單位資產提減 ( 撥回 ) 年率', 'NAV < 8：不撥回', '8 ≦ NAV < 10.5：5.0%']] }],
            refBy: ['提減（撥回）基準日或頻率', '每單位資產提減（撥回）金額或年率'],
          },
        },
        distRule: '每月第一個資產評價日',
        sourceUrl: 'https://life.cardif.com.tw/documents/418719/1546575/112-113.pdf',
        checkedAt: '2026-12-16',
      },
    };
  }
  if (c === 'DMA118' || c === 'DMA119') {
    return {
      code: c,
      group: ['DMA118', 'DMA119'],
      variants: [
        { code: 'DMA118', variant: '月撥現' },
        { code: 'DMA119', variant: '轉投入' },
      ],
      name: '中信-豐收富利3 AB雙核心',
      rawName: '中國信託投信豐收富利3 AB雙核心投資帳戶',
      manager: '中國信託投信',
      currency: '美元',
      variant: c === 'DMA118' ? '月撥現' : '轉投入',
      closed: false,
      series: ['豐收富利'],
      primarySeries: '豐收富利',
      nav: '9.31',
      date: '2026/12/12',
      products: ['豐收富利'],
      navUrl: `https://n.headdao.tw/${c}`,
      change: null,
      history: history([9.31]),
      perf: null,
      perfs: { DMA118: null, DMA119: null },
    };
  }
  throw new ApiError(404, '找不到這檔標的');
}

const summary = (codes: string[], name: string, manager: string, series: string[], nav: string, closed = false): FundSummary[] =>
  codes.map((code, i) => ({
    code,
    group: codes,
    name,
    rawName: `${manager}${name.split('-')[1] ?? name}投資帳戶`,
    manager,
    currency: '美元',
    variant: ['月撥現', '轉投入'][i] ?? '',
    closed,
    series,
    primarySeries: series[0],
    nav,
    date: '2026/12/12',
  }));

/** 搜尋頁假資料：豐收富利、好利成彰是完整列出的商品（可整個訂閱），價值大師、鑫動100 不是。 */
export const MOCK_FUNDS: FundList = {
  funds: [
    ...summary(['DMA070', 'DMA071'], '安聯-豐收富利2 主題趨勢', '安聯投信', ['豐收富利'], '9.12', true),
    ...summary(['DMA112', 'DMA113'], '貝萊德-趨勢得利', '貝萊德投信', ['鑫動100', '好利成彰'], '10.12'),
    ...summary(['DMA114', 'DMA115'], '摩根-豐收富利PLUS', '摩根投信', ['豐收富利'], '9.48'),
    ...summary(['DMA116', 'DMA117'], '安聯-豐收富利2 主題趨勢 PLUS', '安聯投信', ['豐收富利'], '9.38'),
    ...summary(['DMA118', 'DMA119'], '中信-豐收富利3 AB雙核心', '中國信託投信', ['豐收富利'], '9.31'),
    ...summary(['DMA128', 'DMA129'], '中信-Shiller全球多元', '中國信託投信', ['價值大師'], '9.94'),
  ],
  series: [
    { name: '豐收富利', complete: true, codes: ['DMA070', 'DMA071', 'DMA114', 'DMA115', 'DMA116', 'DMA117', 'DMA118', 'DMA119'] },
    { name: '價值大師', complete: false, codes: ['DMA128', 'DMA129'] },
    { name: '鑫動100', complete: false, codes: ['DMA112', 'DMA113'] },
    { name: '好利成彰', complete: true, codes: ['DMA112', 'DMA113'] },
  ],
};

/** 假資料模式的圖卡預覽（實際圖卡由後端產生 1080×1350 PNG） */
function mockCardUrl(code: string, o: CardOptions) {
  const lines = [code.toUpperCase(), '10.12', o.dist ? '當次撥回率 0.415%' : '', o.perf ? '一年 +4.61%／-1.35%' : '', o.trend ? '一年績效圖' : ''].filter(Boolean);
  const H = o.trend ? 1620 : 1350;
  const text = lines.map((t, i) => `<text x="72" y="${200 + i * 160}" font-size="${i === 1 ? 160 : 56}" fill="#F5F5F7">${t}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="${H}"><rect width="1080" height="${H}" fill="#000"/>${text}<text x="72" y="${H - 60}" font-size="33" fill="#A1A1A6">資料來源：法巴人壽官網・僅供參考</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** 聚焦標的假資料：趨勢得利（美元、ETF、中辣）與台灣金贊（台股、大辣） */
export const MOCK_LABELS: FundLabel[] = [
  {
    account: 'DMA112',
    codes: ['DMA112', 'DMA113'],
    name: '貝萊德趨勢得利',
    manager: '貝萊德投信',
    currency: '美元',
    rr: 'RR3',
    aum: '1.52 億美元',
    reportDate: '2026/11/28',
    vol1y: 11.2,
    spice: '中辣',
    allocation: '股票 62%（美國 41%）、債券 31%、現金 7%',
    allocationEstimated: true,
    method: 'ETF 組合：前五大有 5 檔 ETF',
    control: { kind: '恆溫', note: '目標年化波動率10%' },
    distribution: ['DMA112（月撥現）：每月第一個資產評價日撥回；8 ≦ NAV < 10.5：5.0%；10.5 ≦ NAV：5.5%', 'DMA113 為轉投入型'],
    risks: '撥回可能含本金（近 12 個月有 4 個月）',
    badges: ['全球股票', '股債平衡', 'ETF 組合', '風控機制', '美元計價'],
    capitalDistMonths: 4,
    pdfUrl: 'https://cardif.moneydj.com/SaveFile/McpDoc/DMA112-2.pdf',
    overridden: [],
  },
  {
    account: 'DMA083',
    codes: ['DMA083', 'DMA084', 'DMA127'],
    name: '台新台灣金贊',
    manager: '台新投信',
    currency: '台幣',
    rr: 'RR4',
    aum: '4.78 億台幣',
    aumByCode: [
      { codes: ['DMA083'], aum: '4.78 億台幣' },
      { codes: ['DMA084'], aum: '6,774 萬台幣' },
      { codes: ['DMA127'], aum: '2.52 億台幣' },
    ],
    reportDate: '2026/11/28',
    vol1y: 33.4,
    spice: '大辣',
    allocation: '股票 96%（台灣 96%）、現金 4%',
    allocationEstimated: false,
    method: '基金組合：前五大有 5 檔基金',
    control: { kind: '溫控', note: '依台股壓力指數調整持股' },
    distribution: ['每月 1 日撥回；年率 7%', 'DMA084 為轉投入型'],
    risks: '台股集中（96%）、高波動（一年 33.4%）',
    badges: ['台股', '基金組合', '風控機制', '加碼撥回'],
    pdfUrl: 'https://cardif.moneydj.com/SaveFile/McpDoc/DMA083-2.pdf',
    overridden: [],
  },
];

export const MOCK_FOCUS: FocusData = {
  reportDate: '2026/11/28',
  labels: MOCK_LABELS,
  badges: ['台股', '全球股票', '股債平衡', 'ETF 組合', '基金組合', '風控機制', '加碼撥回', '美元計價'],
  spiceLevels: [
    { spice: '不辣', max: 7 },
    { spice: '小辣', max: 10 },
    { spice: '中辣', max: 18 },
    { spice: '大辣', max: null },
  ],
};
