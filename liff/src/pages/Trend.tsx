import { useMemo, useState, type ReactNode } from 'react';
import { navText, pct, tone } from '../lib/fund';
import { chartGeometry, defaultRange, seriesFor, TREND_RANGES, type TrendData, type TrendRange } from '../lib/trend';
import type { FundDetail } from '../lib/types';

const W = 318;
const H = 220;

/**
 * 績效走勢卡（LIFF-DESIGN §5.15）：區間分段控制、含／不含撥回兩個大數字、SVG 走勢圖（點圖或拖曳看單日）、
 * 期初／期末淨值與期間撥回。累積型只有「報酬率」一條線。
 */
export function TrendCard({ fund, data, ranges, head }: { fund: FundDetail; data: TrendData; ranges: TrendRange[]; head: ReactNode }) {
  const [range, setRange] = useState<TrendRange>(() => defaultRange(ranges));
  const [hover, setHover] = useState<number | null>(null);
  // 拖曳時只更新十字線與圓點；整段報酬與路徑只在換區間時重算（成立以來可能 2,000 多點）
  const pts = useMemo(() => seriesFor(data, range), [data, range]);
  const g = useMemo(() => chartGeometry(pts, data.noDist, W, H), [pts, data.noDist]);
  const paths = useMemo(() => ({ w: g.line('withDist'), e: data.noDist ? '' : g.line('withoutDist') }), [g, data.noDist]);
  if (pts.length < 2) return null;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const si = hover == null ? -1 : Math.min(pts.length - 1, Math.max(0, hover));
  const sel = si < 0 ? null : pts[si];
  const shown = sel ?? last;
  const wp = paths.w;
  const cur = fund.currency ? ` ${fund.currency}` : '';
  const aria = data.noDist ? `報酬率 ${pct(last.withDist)}` : `含撥回 ${pct(last.withDist)}，不含撥回 ${pct(last.withoutDist)}`;

  const pick = (e: React.PointerEvent<SVGSVGElement>) => {
    // 滑鼠只在 hover 時顯示；手指要按著才算
    if (e.type === 'pointermove' && e.pointerType !== 'mouse' && hover == null) return;
    const b = e.currentTarget.getBoundingClientRect();
    if (!b.width) return;
    setHover(Math.round(((e.clientX - b.left) / b.width) * (pts.length - 1)));
  };

  return (
    <section className="card-sec trend-card" aria-label="績效走勢">
      {head}
      <div className="segmented inline trend-seg" role="group" aria-label="區間">
        {TREND_RANGES.filter((r) => ranges.includes(r.id)).map((r) => (
          <button
            key={r.id}
            type="button"
            aria-pressed={r.id === range}
            className={r.id === range ? 'on' : ''}
            onClick={() => {
              setRange(r.id);
              setHover(null);
            }}
          >
            {r.label}
          </button>
        ))}
      </div>
      <div className={data.noDist ? 'trend-big one' : 'trend-big'}>
        <div>
          <span className="trend-lab">
            <i className="key key-blue" aria-hidden="true" />
            {data.noDist ? '報酬率' : '含撥回'}
          </span>
          <b className={tone(shown.withDist)}>{pct(shown.withDist)}</b>
        </div>
        {!data.noDist && (
          <div>
            <span className="trend-lab">
              <i className="key key-gray" aria-hidden="true" />
              不含撥回
            </span>
            <b className={tone(shown.withoutDist)}>{pct(shown.withoutDist)}</b>
          </div>
        )}
      </div>
      <p className="label-sm" aria-live="polite">
        {sel ? `${sel.date} 淨值 ${navText(sel.nav, fund.nav)}` : `${first.date} 至 ${last.date}`}
      </p>
      <svg
        className="trend-chart"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={aria}
        onPointerDown={(e) => {
          // 手指拖出圖外也繼續跟著（看第一天、最後一天），放開才回到期末（SPEC-v2 §3.14.5）
          if (e.pointerType !== 'mouse') e.currentTarget.setPointerCapture?.(e.pointerId);
          pick(e);
        }}
        onPointerMove={pick}
        onPointerUp={(e) => e.pointerType !== 'mouse' && setHover(null)}
        onPointerCancel={() => setHover(null)}
        onPointerLeave={(e) => e.pointerType === 'mouse' && setHover(null)}
      >
        <line x1="0" x2={W} y1={g.zero} y2={g.zero} stroke="#D2D2D7" />
        <text x="4" y="16" fontSize="13" fill="#6E6E73">
          {pct(g.dataHi)}
        </text>
        <text x="4" y={H - 6} fontSize="13" fill="#6E6E73">
          {pct(g.dataLo)}
        </text>
        {!data.noDist && <path d={paths.e} fill="none" stroke="#8E8E93" strokeWidth="2" strokeDasharray="5 4" />}
        <path d={`${wp} L${W} ${g.zero} L0 ${g.zero} Z`} fill="#0071E3" fillOpacity="0.08" />
        <path d={wp} fill="none" stroke="#0071E3" strokeWidth="2.5" strokeLinejoin="round" />
        <text x={W - 4} y={g.zero - 6} textAnchor="end" fontSize="13" fill="#6E6E73" stroke="#fff" strokeWidth="4" paintOrder="stroke">
          0%
        </text>
        {sel && (
          <g className="trend-sel">
            <line x1={g.x(si)} x2={g.x(si)} y1="0" y2={H} stroke="#1D1D1F" />
            <circle cx={g.x(si)} cy={g.y(sel.withDist)} r="5" fill="#0071E3" stroke="#fff" strokeWidth="2" />
            {!data.noDist && <circle cx={g.x(si)} cy={g.y(sel.withoutDist)} r="4" fill="#8E8E93" stroke="#fff" strokeWidth="2" />}
          </g>
        )}
      </svg>
      <div className="trend-ends label-sm">
        <span>{first.date}</span>
        <span>{last.date}</span>
      </div>
      <div className="trend-rows">
        <div className="trend-row">
          <span>期初淨值</span>
          <b>{navText(first.nav, fund.nav)}</b>
        </div>
        <div className="trend-row">
          <span>{sel ? '當天淨值' : '期末淨值'}</span>
          <b>{navText(shown.nav, fund.nav)}</b>
        </div>
        {!data.noDist && (
          <div className="trend-row">
            <span>期間撥回</span>
            <b>
              每單位 {shown.cumDist.toFixed(4)}
              {cur}
            </b>
          </div>
        )}
      </div>
      <p className="label-sm">
        {data.noDist
          ? '報酬率 =（期末淨值 − 期初淨值）÷ 期初淨值，與官網績效頁的算法相同。點圖上任一處可看當天數值。'
          : '含撥回 =（期末淨值 − 期初淨值 ＋ 期間每單位撥回金額）÷ 期初淨值，與官網績效頁的算法相同。點圖上任一處可看當天數值。'}
      </p>
    </section>
  );
}
