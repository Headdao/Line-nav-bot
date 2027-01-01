/**
 * 把 CardView 畫成 1080×1350 PNG（加一年績效圖時 1080×1620）：satori 排版成 SVG，resvg 轉 PNG，不需要瀏覽器（SPEC §3.8）。
 * 版面照 LIFF-DESIGN §5.14：黑底、同開場區風格；底部只印一行資料來源，有績效圖時上面加短警語。
 */
import { existsSync, readFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import { cardHeight, CARD_WIDTH, pct, type CardTrend, type CardView } from './view.js';

type Node = { type: string; props: { style?: Record<string, unknown>; children?: unknown } };
const h = (type: string, style: Record<string, unknown>, ...children: unknown[]): Node => ({
  type,
  props: { style, children: children.length === 1 ? children[0] : children },
});

const FG = '#F5F5F7';
const SUB = '#A1A1A6';
const LINE = '#2C2C2E';
const BLUE = '#2997FF';
/** 內容寬：1080 − 72×2 */
const INNER = 936;
const tone = (s: string) => (s.startsWith('+') ? '#30D158' : s.startsWith('-') ? '#FF453A' : FG);

// 原始碼（src/cardgen）和編譯後（dist/src/cardgen）離 repo 根目錄的層數不同
const fontDir = [new URL('../../assets/fonts/', import.meta.url), new URL('../../../assets/fonts/', import.meta.url)].find((u) =>
  existsSync(new URL('NotoSansTC-Bold-subset.otf', u)),
)!;
let fonts: { name: string; data: Buffer; weight: 400 | 700; style: 'normal' }[] | undefined;
function loadFonts() {
  fonts ??= [
    { name: 'Noto Sans TC', data: readFileSync(new URL('NotoSansTC-Regular-subset.otf', fontDir)), weight: 400, style: 'normal' },
    { name: 'Noto Sans TC', data: readFileSync(new URL('NotoSansTC-Bold-subset.otf', fontDir)), weight: 700, style: 'normal' },
  ];
  return fonts;
}

function stat(label: string, value: string, sub: string | undefined, color: string, size: number, width: number): Node {
  return h(
    'div',
    { display: 'flex', flexDirection: 'column', width },
    h('div', { fontSize: 34, color: SUB }, label),
    h('div', { fontSize: size, fontWeight: 700, color, letterSpacing: -1, marginTop: 6 }, value),
    ...(sub ? [h('div', { fontSize: 30, color: SUB, marginTop: 4 }, sub)] : []),
  );
}

/** 帳戶名字級：936px 寬，84px 一行約 11 字。長名稱縮字，避免折太多行把底部擠出 1350px。 */
export const nameSize = (name: string) => (name.length <= 18 ? 84 : name.length <= 30 ? 68 : 56);

const row = (...children: Node[]) => h('div', { display: 'flex', marginBottom: 44 }, ...children);

/** 名字大約折成幾行：中文算 1 個字寬，英數與符號約 0.6 */
function nameLines(name: string): number {
  const em = [...name].reduce((n, c) => n + (c.charCodeAt(0) < 0x2e80 ? 0.6 : 1), 0);
  return Math.max(1, Math.ceil((em * nameSize(name)) / (INNER - 40)));
}

/** 走勢圖高度：名字折行就把圖縮矮（淨值大字不縮），沒有當次撥回那一區就拉高 */
export function chartHeight(v: CardView): number {
  const h = 322 - (nameLines(v.name) * nameSize(v.name) - 84) * 1.15 + (v.dist ? 0 : 170) + (v.trend?.noDist ? 42 : 0);
  return Math.round(Math.min(520, Math.max(180, h)));
}

/** 一年報酬（兼圖例）＋走勢線。含撥回藍色實線、不含撥回灰色虛線，不只靠顏色區分；累積型只有一條 */
function trendSection(v: CardView, t: CardTrend): Node[] {
  const H = chartHeight(v);
  const W = INNER - 74; // 右邊留給「0%」
  const vals = t.noDist ? t.withDist : [...t.withDist, ...t.withoutDist];
  const top = Math.max(0, ...vals);
  const bottom = Math.min(0, ...vals);
  const pad = (top - bottom || 1) * 0.06;
  const x = (i: number) => (i / (t.withDist.length - 1)) * W;
  const y = (n: number) => ((top + pad - n) / (top - bottom + pad * 2)) * H;
  const path = (a: number[]) => a.map((n, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(n).toFixed(1)}`).join(' ');
  const shape = (d: string, p: Record<string, unknown>) => ({ type: 'path', props: { d, fill: 'none', ...p } });
  const zero = y(0);
  const svg = {
    type: 'svg',
    props: {
      width: W,
      height: H,
      viewBox: `0 0 ${W} ${H}`,
      children: [
        shape(`${path(t.withDist)} L${W} ${zero} L0 ${zero} Z`, { fill: BLUE, fillOpacity: 0.16 }),
        shape(`M0 ${zero} L${W} ${zero}`, { stroke: '#636366', strokeWidth: 2 }),
        ...(t.noDist ? [] : [shape(path(t.withoutDist), { stroke: SUB, strokeWidth: 5, strokeDasharray: '14 10' })]),
        shape(path(t.withDist), { stroke: BLUE, strokeWidth: 7, strokeLinejoin: 'round' }),
      ],
    },
  };
  const col = (label: string, value: string, since: string | undefined, line: string) =>
    h(
      'div',
      { display: 'flex', flexDirection: 'column', width: 468 },
      h('div', { display: 'flex', alignItems: 'center', fontSize: 34, color: SUB }, h('div', { width: 44, height: 0, borderTop: line, marginRight: 14 }), label),
      h('div', { fontSize: 72, fontWeight: 700, color: tone(value), letterSpacing: -1, lineHeight: 1.15 }, value),
      ...(since ? [h('div', { fontSize: 30, color: SUB, marginTop: 2 }, `成立以來 ${since}`)] : []),
    );
  const solid = `7px solid ${BLUE}`;
  const range = `${t.noDist ? '' : '含撥回 '}最高 ${pct(Math.max(...t.withDist))}・最低 ${pct(Math.min(...t.withDist))}`;
  return [
    h(
      'div',
      { display: 'flex' },
      ...(t.noDist
        ? [col('一年報酬', v.perf!.withDist, t.since?.withDist, solid)]
        : [
            col('一年報酬・含撥回', v.perf!.withDist, t.since?.withDist, solid),
            col('一年報酬・不含撥回', v.perf!.withoutDist, t.since?.withoutDist, `7px dashed ${SUB}`),
          ]),
    ),
    h(
      'div',
      { display: 'flex', position: 'relative', width: INNER, height: H, marginTop: 30 },
      svg,
      h('div', { position: 'absolute', left: W + 14, top: Math.max(0, Math.min(H - 44, zero - 22)), fontSize: 30, color: SUB }, '0%'),
    ),
    h('div', { display: 'flex', justifyContent: 'space-between', marginTop: 10, fontSize: 30, color: SUB }, h('div', {}, t.from), h('div', {}, range), h('div', {}, t.to)),
  ];
}

export function cardTree(v: CardView): Node {
  // 兩欄各 468
  const rows: Node[] = [];
  if (v.dist) {
    const sub = `${v.dist.label}・基準日 ${v.dist.baseDate}${v.dist.nextBaseDate ? `・下一次 ${v.dist.nextBaseDate}` : ''}`;
    rows.push(row(stat('當次撥回率', v.dist.rate, sub, BLUE, 82, INNER)));
  }
  if (v.trend && v.perf) {
    rows.push(...trendSection(v, v.trend));
  } else if (v.perf) {
    rows.push(
      row(
        stat('一年報酬・含撥回', v.perf.withDist, undefined, tone(v.perf.withDist), 64, 468),
        stat('一年報酬・不含撥回', v.perf.withoutDist, undefined, tone(v.perf.withoutDist), 64, 468),
      ),
    );
    if (v.perf.asOf) rows.push(h('div', { display: 'flex', fontSize: 30, color: SUB, marginTop: -30, marginBottom: 44 }, `績效日期 ${v.perf.asOf}`));
  }
  return h(
    'div',
    { width: CARD_WIDTH, height: cardHeight(v), display: 'flex', flexDirection: 'column', background: '#000000', color: FG, fontFamily: 'Noto Sans TC' },
    h(
      'div',
      { display: 'flex', flexDirection: 'column', padding: '84px 72px 0' },
      h('div', { fontSize: 34, fontWeight: 700, color: SUB }, v.kicker),
      h('div', { fontSize: nameSize(v.name), fontWeight: 700, lineHeight: 1.15, letterSpacing: -1, marginTop: 10 }, v.name),
    ),
    h(
      'div',
      { display: 'flex', alignItems: 'flex-end', padding: '48px 72px 0' },
      h('div', { fontSize: 180, fontWeight: 700, lineHeight: 1, letterSpacing: -6 }, v.nav),
      h('div', { fontSize: 40, color: SUB, marginLeft: 28, marginBottom: 14 }, `淨值 ${v.navDate}`),
    ),
    ...(rows.length
      ? [h('div', { display: 'flex', flexDirection: 'column', margin: v.trend ? '48px 72px 0' : '60px 72px 0', paddingTop: v.trend ? 32 : 48, borderTop: `2px solid ${LINE}` }, ...rows)]
      : []),
    h('div', { display: 'flex', flexGrow: 1 }),
    v.warning
      ? h(
          'div',
          { display: 'flex', flexDirection: 'column', padding: '22px 72px 36px', borderTop: `2px solid ${LINE}`, fontSize: 30, lineHeight: 1.4, color: SUB },
          h('div', { display: 'flex', color: FG }, v.warning),
          h('div', { display: 'flex', marginTop: 4 }, v.source),
        )
      : h('div', { display: 'flex', padding: '36px 72px 48px', borderTop: `2px solid ${LINE}`, fontSize: 33, color: SUB }, v.source),
  );
}

export async function renderCard(v: CardView): Promise<Buffer> {
  const svg = await satori(cardTree(v) as any, { width: CARD_WIDTH, height: cardHeight(v), fonts: loadFonts() });
  return new Resvg(svg, { fitTo: { mode: 'original' } }).render().asPng();
}
