import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { TabBar } from '../components/TabBar';
import { Disclaimer, useApp } from '../lib/context';
import { BADGES, filterLabels, filterParams, originText, readFilter, SPICES, spiceLevel, spiceRange, type FocusFilter } from '../lib/focus';
import { formatCodes } from '../lib/format';
import type { FocusData, FundLabel, Spice } from '../lib/types';
import type { BackState } from './Search';

/** 辣度配色（LIFF-DESIGN §2）：條色、文字色 */
const SPICE_COLORS: Record<Spice, { bar: string; text: string }> = {
  不辣: { bar: '#34C759', text: '#248A3D' },
  小辣: { bar: '#FF9F0A', text: '#A05A00' },
  中辣: { bar: '#FF6A00', text: '#B34700' },
  大辣: { bar: '#FF3B30', text: '#D70015' },
};

/** 辣度熱度條（§5.8）：4 格，亮起格數 = 等級，旁邊一定寫文字 */
export function SpiceBar({ spice, vol }: { spice?: Spice; vol?: number }) {
  const lv = spiceLevel(spice);
  const c = spice ? SPICE_COLORS[spice] : null;
  return (
    <span className="spice" aria-label={`辣度：${spice ?? '無資料'}${vol != null ? `，一年波動 ${vol.toFixed(1)}%` : ''}`}>
      <span className="spice-cells" aria-hidden="true">
        {SPICES.map((s, i) => (
          <i key={s} style={{ background: i < lv && c ? c.bar : undefined }} />
        ))}
      </span>
      <b style={{ color: c?.text }} aria-hidden="true">
        {spice ?? '—'}
      </b>
      {vol != null && (
        <span className="spice-vol" aria-hidden="true">
          一年波動 {vol.toFixed(1)}%
        </span>
      )}
    </span>
  );
}

/** 特色徽章（§5.7）：固定 8 個，有的黑底白字，沒有的白底灰字細框；用 aria-label 說是／否 */
export function BadgeGrid({ all, on }: { all: string[]; on: string[] }) {
  return (
    <ul className="badges" aria-label="特色">
      {all.map((b) => {
        const has = on.includes(b);
        return (
          <li key={b} className={has ? 'on' : ''} aria-label={`${b}：${has ? '是' : '否'}`}>
            {b}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 聚焦標的（SPEC §3.11、LIFF-DESIGN §5.6–§5.8）：比爾精選的帳戶，每檔一張卡，像看食品標示一樣挑。
 * 可依特色徽章（全部都要有）和辣度篩選，條件放在網址，從單檔頁返回時還在。
 */
export function Focus() {
  const { api } = useApp();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<FocusData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.focus().then(
      (d) => alive && setData(d),
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [api]);

  const badges = data?.badges?.length ? data.badges : BADGES;
  const filter = readFilter(params, badges);
  const shown = useMemo(() => (data ? filterLabels(data.labels, filter) : []), [data, filter.badges.join(','), filter.spice]);
  const filtered = filter.badges.length > 0 || filter.spice != null;
  const set = (f: FocusFilter) => setParams(filterParams(f), { replace: true });
  const toggleBadge = (b: string) => set({ ...filter, badges: filter.badges.includes(b) ? filter.badges.filter((x) => x !== b) : [...filter.badges, b] });
  const toggleSpice = (s: Spice) => set({ ...filter, spice: filter.spice === s ? null : s });
  const back: BackState = { from: `${location.pathname}${location.search}`, label: '聚焦標的' };

  return (
    <div className="page">
      <header className="hero search-hero">
        <p className="hero-kicker">聚焦標的</p>
        <h1 className="hero-title">
          看標示，
          <br />
          挑類全委。
        </h1>
        <p className="hero-hint">
          {data?.reportDate ? `資料截至 ${data.reportDate} 月報` : '資料來自各帳戶月報'}。黑底的徽章，就是這檔帳戶有的特色。
        </p>
      </header>

      {error && (
        <p className="notice" role="alert">
          載入失敗：{error}
        </p>
      )}
      {!data && !error && (
        <div className="center" aria-busy="true">
          載入中…
        </div>
      )}

      {data && data.labels.length === 0 && (
        <p className="empty">聚焦標的的標示準備中。每月 15 日後讀到各帳戶的月報，就會出現在這裡。</p>
      )}

      {data && data.labels.length > 0 && (
        <>
          <section className="filters" aria-label="篩選">
            <span className="label">依特色篩選（全部都要有）</span>
            <div className="chips">
              {badges.map((b) => (
                <button key={b} type="button" className="chip" aria-pressed={filter.badges.includes(b)} onClick={() => toggleBadge(b)}>
                  {b}
                </button>
              ))}
            </div>
            <span className="label">依辣度篩選</span>
            <div className="segmented inline" role="group" aria-label="辣度">
              {SPICES.map((s) => (
                <button key={s} type="button" aria-pressed={filter.spice === s} className={filter.spice === s ? 'on' : ''} onClick={() => toggleSpice(s)}>
                  {s}
                </button>
              ))}
            </div>
          </section>

          <div className="result-line">
            <span role="status">
              {filtered ? `符合 ${shown.length} 檔，共 ${data.labels.length} 檔` : `共 ${data.labels.length} 檔`}
            </span>
            {filtered && (
              <button type="button" className="link-btn inline" onClick={() => set({ badges: [], spice: null })}>
                清除篩選
              </button>
            )}
          </div>

          {shown.length === 0 && <p className="empty">沒有同時符合這些條件的帳戶，試著少選一個。</p>}
          <div className="focus-list">
            {shown.map((l) => (
              <FocusCard key={l.account} label={l} badges={badges} back={back} />
            ))}
          </div>

          <Legend levels={data.spiceLevels} />
        </>
      )}

      <Disclaimer />
      <TabBar />
    </div>
  );
}

function FocusCard({ label: l, badges, back }: { label: FundLabel; badges: string[]; back: BackState }) {
  return (
    <article className="card focus-card" aria-label={l.name}>
      <Link to={`/fund/${l.account}`} state={back} className="focus-head">
        <span className="focus-title">
          <h2>{l.name}</h2>
          <span className="row-sub">
            {formatCodes(l.codes)}・{originText(l)}
          </span>
        </span>
        <Icon name="chevron" size={16} color="#AEAEB2" width={2.5} />
      </Link>
      <div className="focus-row">
        <span className="focus-key">波動度</span>
        <SpiceBar spice={l.spice} vol={l.vol1y} />
      </div>
      <BadgeGrid all={badges} on={l.badges} />
      <p className="allergen">
        <b>主要風險</b>
        {l.risks || '—'}
      </p>
      <Link to={`/fund/${l.account}/label`} state={back} className="more">
        查看完整標示
        <Icon name="chevron" size={14} width={2.5} />
      </Link>
    </article>
  );
}

/** 辣度分級，API 沒給時用這份（同後端 SPICE_LEVELS） */
const DEFAULT_LEVELS: FocusData['spiceLevels'] = [
  { spice: '不辣', max: 7 },
  { spice: '小辣', max: 10 },
  { spice: '中辣', max: 18 },
  { spice: '大辣', max: null },
];

/** 標示怎麼看？（預設收起）；聚焦標的頁和單檔標示子頁共用 */
export function Legend({ levels = DEFAULT_LEVELS }: { levels?: FocusData['spiceLevels'] }) {
  return (
    <details className="card-sec legend">
      <summary>標示怎麼看？</summary>
      <p className="label-sm">標示只描述帳戶裡有什麼，不代表績效好壞。</p>
      <dl className="legend-list">
        <dt>辣度</dt>
        <dd>
          看月報上的一年波動度：
          {levels.map((l) => `${l.spice} ${spiceRange(levels, l.spice)}`).join('、')}。
        </dd>
        <dt>特色徽章</dt>
        <dd>依月報的資產配置與前五大持股、投資帳戶介紹的撥回與風控說明判斷，黑底表示有。</dd>
        <dt>保存方式</dt>
        <dd>恆溫＝有明確的波動目標；溫控＝依指標調整持股；常溫＝由經理人依市場判斷調整。</dd>
        <dt>過敏原</dt>
        <dd>這檔帳戶要特別留意的風險，例如集中單一市場、非投資等級債、撥回可能含本金。</dd>
      </dl>
    </details>
  );
}

/** 淨重：兩個以上代號時逐代號列，例如 107 億台幣(DMA124) 換行 11 億台幣(DMA125) */
function aumText(l: FundLabel): ReactNode {
  if (!l.aumByCode?.length) return l.aum ?? '—';
  return l.aumByCode.map((r, i) => (
    <span key={r.codes[0]} className="aum-row">
      {i > 0 && <br />}
      {`${r.aum}(${formatCodes(r.codes)})`}
    </span>
  ));
}

/** 單檔頁的完整標示（§5.6）：黑框食品標籤，最下方收合帳戶基本資料（正式版） */
export function FoodLabel({ label: l, profile }: { label: FundLabel; profile?: ReactNode }) {
  const rows: [string, ReactNode][] = [
    ['品名', l.name],
    ['代號', formatCodes(l.codes)],
    ['製造商', l.manager ?? '—'],
    ['產地', originText(l)],
    ['淨重', aumText(l)],
    ['成份表', `${l.allocation}${l.allocationEstimated ? '（依月報圓餅圖估算）' : ''}`],
    ['辣度', <SpiceBar key="s" spice={l.spice} vol={l.vol1y} />],
    ['料理方式', l.method],
    ['保存方式', `${l.control.kind}：${l.control.note}`],
    [
      '撥回方式',
      l.distribution.length ? (
        <span key="d" className="pre">
          {l.distribution.join('\n')}
        </span>
      ) : (
        '—'
      ),
    ],
  ];
  return (
    <section className="food-label" aria-label="類全委標示">
      <h2>類全委標示</h2>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k} className="food-row">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
        <div className="food-row allergen-row">
          <dt>過敏原</dt>
          <dd>{l.risks || '—'}</dd>
        </div>
        <div className="food-row">
          <dt>標示日期</dt>
          <dd>{l.reportDate} 月報</dd>
        </div>
      </dl>
      {profile}
      <p className="label-sm">
        資料來源：{l.manager ?? ''}帳戶月報（
        <a href={l.pdfUrl} target="_blank" rel="noreferrer">
          PDF
        </a>
        ）與法巴人壽官網投資帳戶介紹，月報日期 {l.reportDate}。
      </p>
    </section>
  );
}
