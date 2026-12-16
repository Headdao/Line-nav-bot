/**
 * 把 CardView 畫成 1080×1350 PNG：satori 排版成 SVG，resvg 轉 PNG，不需要瀏覽器（SPEC §3.8）。
 * 版面照 LIFF-DESIGN §5.14：黑底、同開場區風格；底部只印一行資料來源。
 */
import { existsSync, readFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import { CARD_HEIGHT, CARD_WIDTH, type CardView } from './view.js';

type Node = { type: string; props: { style?: Record<string, unknown>; children?: unknown } };
const h = (type: string, style: Record<string, unknown>, ...children: unknown[]): Node => ({
  type,
  props: { style, children: children.length === 1 ? children[0] : children },
});

const FG = '#F5F5F7';
const SUB = '#A1A1A6';
const LINE = '#2C2C2E';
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

export function cardTree(v: CardView): Node {
  // 內容寬 1080 − 72×2 = 936，兩欄各 468
  const rows: Node[] = [];
  if (v.dist) {
    const sub = `${v.dist.label}・基準日 ${v.dist.baseDate}${v.dist.nextBaseDate ? `・下一次 ${v.dist.nextBaseDate}` : ''}`;
    rows.push(row(stat('當次撥回率', v.dist.rate, sub, '#2997FF', 82, 936)));
  }
  if (v.perf) {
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
    { width: CARD_WIDTH, height: CARD_HEIGHT, display: 'flex', flexDirection: 'column', background: '#000000', color: FG, fontFamily: 'Noto Sans TC' },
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
      ? [h('div', { display: 'flex', flexDirection: 'column', margin: '60px 72px 0', paddingTop: 48, borderTop: `2px solid ${LINE}` }, ...rows)]
      : []),
    h('div', { display: 'flex', flexGrow: 1 }),
    h('div', { display: 'flex', padding: '36px 72px 48px', borderTop: `2px solid ${LINE}`, fontSize: 33, color: SUB }, v.source),
  );
}

export async function renderCard(v: CardView): Promise<Buffer> {
  const svg = await satori(cardTree(v) as any, { width: CARD_WIDTH, height: CARD_HEIGHT, fonts: loadFonts() });
  return new Resvg(svg, { fitTo: { mode: 'original' } }).render().asPng();
}
