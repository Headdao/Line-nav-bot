import { useEffect, useState } from 'react';
import { Link, Route, Routes, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { ConfirmSheet, wholeCancelText } from '../components/ConfirmSheet';
import { Icon } from '../components/Icon';
import { SubHead } from '../components/SubHead';
import { ApiError } from '../lib/api';
import { Disclaimer, useApp } from '../lib/context';
import {
  alertSettingOf,
  alertSummary,
  currentProduct,
  parseAlertForm,
  distOf,
  hasDistribution,
  kicker,
  navDigits,
  navRows,
  navText,
  pct,
  perfCode,
  perfsDiffer,
  periodOrder,
  profileRows,
  profileSummary,
  samePerfVariants,
  signed,
  subState,
  summaryPeriods,
  tone,
  withFund,
  withoutFund,
  withPlacement,
  withoutProduct,
} from '../lib/fund';
import type { AlertItem, FundDetail, FundPerf, Me, Subs } from '../lib/types';
import { BADGES } from '../lib/focus';
import { BadgeGrid, FoodLabel, Legend, SpiceBar } from './Focus';
import { NotFound } from './Placeholder';
import type { BackState } from './Search';
import { SharePage } from './Share';
import { TrendCard } from './Trend';
import { allNavRows, availableRanges, trendData } from '../lib/trend';

interface Props {
  fund: FundDetail;
  me: Me | null;
  busy: boolean;
  save: (next: Subs) => Promise<void>;
  /** 到價提醒存好之後更新 me.alerts */
  onAlerts: (alerts: AlertItem[]) => void;
}

/**
 * 單檔頁（LIFF-DESIGN §5.1、§5.4、§5.5、§5.11a、§5.12）。
 * /fund/:code 主頁，/perf 績效、/nav 淨值紀錄、/settings 所屬商品與到價提醒 三個子頁共用一次載入的資料。
 */
export function FundRoutes() {
  const { api } = useApp();
  const code = (useParams().code ?? '').toUpperCase();
  const valid = /^DMA\d{3}$/.test(code);
  const [fund, setFund] = useState<FundDetail | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!valid) return;
    let alive = true;
    setFund(null);
    setError(null);
    setSaveError(null);
    api.fund(code).then(
      (f) => alive && setFund(f),
      (e: Error) => alive && setError({ status: e instanceof ApiError ? e.status : 0, message: e.message }),
    );
    // 訂閱狀態拿不到（例如登入過期）時，頁面照樣顯示，只是不出現訂閱相關按鈕
    api.me().then(
      (m) => alive && setMe(m),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [api, code, valid]);

  async function save(next: Subs) {
    setBusy(true);
    setSaveError(null);
    try {
      setMe(await api.putSubs(next));
    } catch (e) {
      setSaveError(`沒有存成功：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  if (!valid || error?.status === 404) return <NotFound />;
  if (error)
    return (
      <div className="page">
        <div className="center">
          <h1>載入失敗</h1>
          <p style={{ margin: 0 }}>{error.message}</p>
          <Link to="/">回到我的標的</Link>
        </div>
      </div>
    );
  if (!fund)
    return (
      <div className="page">
        <div className="center" aria-busy="true">
          載入中…
        </div>
      </div>
    );

  const onAlerts = (alerts: AlertItem[]) => setMe((m) => m && { ...m, alerts });
  const props = { fund, me, busy, save, onAlerts };
  return (
    <>
      {saveError && (
        <p className="notice toast" role="alert">
          {saveError}
        </p>
      )}
      <Routes>
        <Route index element={<FundMain {...props} />} />
        <Route path="perf" element={<FundPerfPage {...props} />} />
        <Route path="nav" element={<FundNavPage {...props} />} />
        <Route path="settings" element={<FundSettingsPage {...props} />} />
        <Route path="profile" element={<FundProfilePage {...props} />} />
        <Route path="label" element={<FundLabelPage {...props} />} />
        <Route path="share" element={<ShareRoute fund={fund} />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </>
  );
}

const Check = () => (
  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#30D158" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 12l5 5 9-10" />
  </svg>
);

/** 從哪一頁進來（搜尋訂閱等）；子頁之間來回時一路帶著，返回鍵才回得去。 */
const useBack = () => (useLocation().state as BackState | null) ?? null;

function CardHead({ title, to, label = '顯示全部' }: { title: string; to?: string; label?: string }) {
  const back = useBack();
  return (
    <div className="card-head">
      <h2>{title}</h2>
      {to && (
        <Link to={to} state={back} className="more">
          {label}
          <Icon name="chevron" size={14} width={2.5} />
        </Link>
      )}
    </div>
  );
}

function FundMain({ fund, me, busy, save }: Props) {
  const state = subState(me, fund);
  const dist = distOf(fund);
  const [pc, setPc] = useVariant(fund);
  const perf = fund.perfs[pc] ?? null;
  const digits = navDigits(fund.nav);
  const recent = navRows(fund.history).slice(0, 3);
  const product = currentProduct(me, fund);
  const multi = fund.products.length > 1;
  const base = `/fund/${fund.code}`;
  const [confirmWhole, setConfirmWhole] = useState(false);
  const back = useBack();
  const trend = trendData(fund);
  const ranges = availableRanges(trend);

  return (
    <div className="page">
      <header className="hero fund-hero">
        <Link to={back?.from ?? '/'} className="back back-dark">
          <Icon name="back" size={20} width={2.5} />
          {back?.label ?? '我的標的'}
        </Link>
        <p className="hero-kicker">{kicker(fund)}</p>
        <h1 className="fund-name">{fund.name}</h1>
        {fund.closed && <p className="hero-note">本投資標的於 2023/7/1 後不提供新契約連結</p>}
        <div className="fund-nav">
          <span className="fund-nav-num">{fund.nav ?? '—'}</span>
          {fund.change && (
            <span className={`fund-change ${tone(fund.change.diff, digits)}`} aria-label={`比前一日 ${signed(fund.change.diff, digits)}`}>
              {signed(fund.change.diff, digits)}
            </span>
          )}
        </div>
        <span className="hero-date">淨值日期 {fund.date ?? '—'}</span>
        {me && (
          <div className="hero-buttons">
            {state === 'none' ? (
              <button type="button" className="pill pill-primary" disabled={busy} onClick={() => save(withFund(me, fund))}>
                訂閱
              </button>
            ) : (
              <span className="pill pill-dark">
                <Check />
                {state === 'whole' ? '已訂閱整個商品' : '已訂閱'}
              </span>
            )}
          </div>
        )}
      </header>

      {hasDistribution(fund) && (
        <section className="card-sec" aria-label="當次撥回">
          {dist ? (
            <>
              <span className="label">
                當次撥回率（{dist.code} {dist.variant}）
              </span>
              {dist.rate != null ? (
                <>
                  <span className="dist-rate">{dist.rate.toFixed(3)}%</span>
                  <span className="label-sm">
                    每單位撥回 {dist.amount}
                    {fund.currency ? ` ${fund.currency}` : ''} ÷ {dist.navLabel} {dist.baseNav}，依撥回金額 ÷ {dist.navLabel}換算
                  </span>
                </>
              ) : (
                <>
                  <span className="dist-rate muted">—</span>
                  <span className="label-sm">
                    每單位撥回 {dist.amount}
                    {fund.currency ? ` ${fund.currency}` : ''}，{dist.navLabel}待更新。
                  </span>
                </>
              )}
            </>
          ) : (
            <>
              <span className="label">當次撥回率</span>
              <span className="dist-rate muted">—</span>
              <span className="label-sm">撥回資料準備中。</span>
            </>
          )}
          <div className="two-col">
            <div className="kv">
              <span>當次基準日</span>
              <b>{dist?.baseDate ?? '—'}</b>
            </div>
            <div className="kv">
              <span>下一次基準日</span>
              <b>{fund.baseDate?.next ?? '—'}</b>
            </div>
          </div>
          {fund.baseDate && <p className="label-sm">規則：{fund.baseDate.rule}</p>}
        </section>
      )}

      {/* 回補過成立以來淨值的代號：走勢卡取代績效摘要卡，完整績效表在「顯示全部」（LIFF-DESIGN §5.15） */}
      {ranges.length > 0 ? (
        <TrendCard key={fund.code} fund={fund} data={trend!} ranges={ranges} head={<CardHead title="績效走勢" to={perf ? `${base}/perf` : undefined} />} />
      ) : (
        <section className="card-sec" aria-label="績效">
          <CardHead title="績效" to={perf ? `${base}/perf${pc !== fund.code ? `?v=${pc}` : ''}` : undefined} />
          {perf && setPc && <Switcher fund={fund} value={pc} onChange={setPc} inline />}
          {perf ? (
            <>
              <div className="perf-grid">
                {summaryPeriods(perf).flatMap((p) => [
                  <PerfCell key={`${p}w`} label={`${p}・含撥回`} value={perf.withDist[p]} strong />,
                  <PerfCell key={`${p}o`} label={`${p}・不含撥回`} value={perf.withoutDist[p]} />,
                ])}
              </div>
              <span className="label-sm">
                {fund.group.length > 1 ? `${pc} ${fund.variants.find((v) => v.code === pc)?.variant ?? ''}・` : ''}
                資料日期 {perf.asOf}，共 {periodOrder(perf, []).length} 個期間
              </span>
            </>
          ) : (
            <p className="body-text">績效資料準備中，會照抄官網的含撥回與不含撥回報酬。</p>
          )}
        </section>
      )}

      {fund.label && (
        <section className="card-sec" aria-label="類全委標示">
          <CardHead title="類全委標示" to={`${base}/label`} />
          <div className="focus-row">
            <span className="focus-key">辣度</span>
            <SpiceBar spice={fund.label.spice} vol={fund.label.vol1y} />
          </div>
          <p className="allergen">
            <b>過敏原</b>
            {fund.label.risks || '—'}
          </p>
          <span className="label-sm">標示日期 {fund.label.reportDate} 月報</span>
        </section>
      )}

      <section className="card-sec" aria-label="淨值紀錄">
        <CardHead title="淨值紀錄" to={fund.history.length ? `${base}/nav` : undefined} />
        {recent.length ? (
          <div className="nav-list">
            {recent.map((r) => (
              <div key={r.date} className="nav-row">
                <span>{r.date}</span>
                <span className="nav-row-r">
                  <b>{navText(r.nav, fund.nav)}</b>
                  <span className={`nav-diff ${tone(r.diff, digits)}`}>{r.diff == null ? '—' : signed(r.diff, digits)}</span>
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="body-text">從上線日起每天記錄淨值，目前還沒有資料。</p>
        )}
      </section>

      {/* 聚焦帳戶的基本資料收在標示最下方（LIFF-DESIGN §5.6）；其他帳戶直接顯示成一般卡片 */}
      {!fund.label && fund.profile && profileSummary(fund.profile).length > 0 && (
        <section className="card-sec" aria-label="帳戶基本資料">
          <CardHead title="帳戶基本資料" to={`${base}/profile`} />
          <div className="profile-list">
            {profileSummary(fund.profile).map((r) => (
              <div key={r.label} className="profile-row">
                <span>{r.label}</span>
                <b>{r.value}</b>
              </div>
            ))}
          </div>
        </section>
      )}

      {me && (
        <section className="card-sec settings-card" aria-label={state === 'none' ? '到價提醒' : '所屬商品與提醒'}>
          <CardHead title={state === 'none' ? '到價提醒' : '所屬商品與提醒'} to={`${base}/settings`} label="設定" />
          <div className="settings-list">
            {state !== 'none' &&
              (state === 'single' && multi ? (
                <Link to={`${base}/settings`} state={back} className="set-row">
                  所屬商品
                  <span className="set-val">{product}</span>
                  <Icon name="chevron" size={14} color="#AEAEB2" width={2.5} />
                </Link>
              ) : (
                <div className="set-row">
                  所屬商品
                  <span className="set-val">{product}</span>
                </div>
              ))}
            <Link to={`${base}/settings`} state={back} className="set-row">
              到價提醒
              <span className="set-val">{alertSummary(alertSettingOf(me, fund))}</span>
              <Icon name="chevron" size={14} color="#AEAEB2" width={2.5} />
            </Link>
            {state === 'single' && (
              <button type="button" className="set-row set-danger" disabled={busy} onClick={() => save(withoutFund(me, fund))}>
                取消訂閱
              </button>
            )}
            {state === 'whole' && (
              <>
                <button type="button" className="set-row set-danger" disabled={busy} onClick={() => save(withoutFund(me, fund))}>
                  從「{product}」移除這檔
                </button>
                <button type="button" className="set-row set-danger" disabled={busy} onClick={() => setConfirmWhole(true)}>
                  取消訂閱整個「{product}」
                </button>
                <p className="set-note">
                  這檔是整個「{product}」訂閱的一部分。移除後「{product}」照樣訂閱、之後新上架的標的照樣加入，這檔會列在 <Link to="/">我的標的</Link> 的「已移除」，隨時可以加回。
                </p>
              </>
            )}
            {confirmWhole && (
              <ConfirmSheet
                {...wholeCancelText(me, product)}
                onConfirm={() => {
                  setConfirmWhole(false);
                  save(withoutProduct(me, product));
                }}
                onCancel={() => setConfirmWhole(false)}
              />
            )}
          </div>
        </section>
      )}

      <div className="buttons two">
        <a href={fund.navUrl} className="btn btn-primary" target="_blank" rel="noreferrer">
          官網淨值頁
        </a>
        {fund.nav && (
          <Link to={`${base}/share`} state={back} className="btn btn-gray">
            產生分享圖卡
          </Link>
        )}
      </div>
      <Disclaimer />
      <div className="spacer bottom-pad" />
    </div>
  );
}

/** 帳戶基本資料子頁（SPEC §3.10）：全部欄位照原文，引用的註列在欄位下方，註底下的表格照原表。 */
function FundProfilePage({ fund }: Props) {
  const back = useBack();
  const p = fund.profile;
  return (
    <div className="page">
      <SubHead title="帳戶基本資料" back={`/fund/${fund.code}`} backLabel={fund.name} state={back} />
      {p ? (
        <section className="card-sec">
          {profileRows(p).map((r) => (
            <div key={r.label} className="profile-field">
              <span className="label-sm">{r.label}</span>
              <p className="body-text pre">{r.value}</p>
              {r.notes.map((n) => (
                <div key={n.num} className="profile-note">
                  <p className="label-sm pre">
                    註 {n.num}：{n.text}
                  </p>
                  {n.tables.map((t, ti) => (
                    <div key={ti} className="note-table-wrap">
                      <table className="table note-table">
                        <tbody>
                          {t.rows.map((row, ri) => (
                            <tr key={ri}>
                              {row.map((cell, ci) => (
                                <td key={ci} className="pre">
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              ))}
              {r.seeAlso.length > 0 && <p className="label-sm">見註 {r.seeAlso.join('、')}</p>}
            </div>
          ))}
          <p className="label-sm">
            資料來源：法巴人壽官網投資帳戶介紹
            {p.sourceUrl && (
              <>
                （
                <a href={p.sourceUrl} target="_blank" rel="noreferrer">
                  PDF
                </a>
                ）
              </>
            )}
            ，{p.checkedAt} 檢查
          </p>
        </section>
      ) : (
        <section className="card-sec">
          <p className="body-text">帳戶基本資料準備中。</p>
        </section>
      )}
      <Disclaimer />
      <div className="spacer bottom-pad" />
    </div>
  );
}

/** 類全委標示子頁（LIFF-DESIGN §5.6）：特色徽章、完整食品標籤，帳戶基本資料（正式版）收合在最下方。 */
function FundLabelPage({ fund }: Props) {
  const back = useBack();
  const l = fund.label;
  return (
    <div className="page">
      <SubHead title="類全委標示" back={`/fund/${fund.code}`} backLabel={fund.name} state={back} />
      {l ? (
        <>
          <section className="card-sec" aria-label="特色徽章">
            <h2 className="sec-title">特色</h2>
            <BadgeGrid all={BADGES} on={l.badges} />
          </section>
          <FoodLabel
            label={l}
            profile={
              <details className="formal">
                <summary>帳戶基本資料（正式版）</summary>
                <p className="label-sm">內容同上方標示，這裡是官方用語原文。</p>
                {fund.profile && profileSummary(fund.profile).length > 0 ? (
                  <div className="profile-list">
                    {profileSummary(fund.profile).map((r) => (
                      <div key={r.label} className="profile-row">
                        <span>{r.label}</span>
                        <b>{r.value}</b>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="body-text">帳戶基本資料準備中。</p>
                )}
                {fund.profile && (
                  <Link to={`/fund/${fund.code}/profile`} state={back} className="more">
                    全部欄位與註
                    <Icon name="chevron" size={14} width={2.5} />
                  </Link>
                )}
              </details>
            }
          />
          <Legend />
        </>
      ) : (
        <section className="card-sec">
          <p className="body-text">這檔不在聚焦標的清單，沒有類全委標示。</p>
          <Link to={`/fund/${fund.code}/profile`} state={back}>
            看帳戶基本資料
          </Link>
        </section>
      )}
      <Disclaimer />
      <div className="spacer bottom-pad" />
    </div>
  );
}

function PerfCell({ label, value, strong }: { label: string; value?: number; strong?: boolean }) {
  return (
    <div className="kv">
      <span>{label}</span>
      <b className={`${tone(value)}${strong ? '' : ' light'}`}>{value == null ? '—' : pct(value)}</b>
    </div>
  );
}

/** 同組代號（月撥現／轉投入…）績效不同時的切換器，選擇存在網址 ?v=，重新整理不會跑掉。 */
function useVariant(fund: FundDetail): [string, ((c: string) => void) | null] {
  const [params, setParams] = useSearchParams();
  const back = useBack();
  const wanted = params.get('v')?.toUpperCase() ?? fund.code;
  const code = perfCode(fund, fund.group.includes(wanted) ? wanted : fund.code) ?? fund.code;
  // setParams 不帶 state 會把 location.state 清掉，返回鍵就回不到搜尋頁
  const set = (c: string) => setParams({ v: c }, { replace: true, state: back });
  return [code, perfsDiffer(fund) ? set : null];
}

function Switcher({ fund, value, onChange, inline }: { fund: FundDetail; value: string; onChange: (c: string) => void; inline?: boolean }) {
  const options = fund.variants.filter((v) => fund.perfs[v.code]);
  return (
    <div className={`segmented${inline ? ' inline' : ''}`} role="radiogroup" aria-label="撥回方式">
      {options.map((v) => (
        <button key={v.code} type="button" role="radio" aria-checked={v.code === value} className={v.code === value ? 'on' : ''} onClick={() => onChange(v.code)}>
          {v.variant || v.code}
        </button>
      ))}
    </div>
  );
}

function FundPerfPage({ fund }: Props) {
  const back = useBack();
  const [code, setCode] = useVariant(fund);
  const perf: FundPerf | null = fund.perfs[code] ?? null;
  const same = samePerfVariants(fund);
  return (
    <div className="page">
      <SubHead title="績效" back={`/fund/${fund.code}`} backLabel={fund.name} state={back} />
      {setCode && <Switcher fund={fund} value={code} onChange={setCode} />}
      <section className="card-sec">
        <div className="card-head">
          <h2>績效</h2>
          {perf && <span className="label-sm">資料日期 {perf.asOf}</span>}
        </div>
        {perf ? (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">期間</th>
                <th scope="col">含撥回</th>
                <th scope="col">不含撥回</th>
              </tr>
            </thead>
            <tbody>
              {/* 完整表照官網表頭順序；config.perfPeriods 只挑文字查詢的期間，拿來排序會把短期和長期穿插 */}
              {periodOrder(perf, []).map((p) => (
                <tr key={p}>
                  <th scope="row">{p}</th>
                  <td className={`strong ${tone(perf.withDist[p])}`}>{perf.withDist[p] == null ? '—' : pct(perf.withDist[p])}</td>
                  <td className={tone(perf.withoutDist[p])}>{perf.withoutDist[p] == null ? '—' : pct(perf.withoutDist[p])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="body-text">績效資料準備中。</p>
        )}
        {same && <p className="label-sm">{same.join('、')}的績效相同。</p>}
      </section>
      <Disclaimer />
      <div className="spacer bottom-pad" />
    </div>
  );
}

/** 淨值紀錄一頁幾列（LIFF-DESIGN §5.15：成立以來可能 2,000 多筆，分頁顯示） */
export const NAV_PAGE_SIZE = 60;

function FundNavPage({ fund }: Props) {
  const back = useBack();
  const rows = allNavRows(fund);
  const [shownCount, setShownCount] = useState(NAV_PAGE_SIZE);
  const digits = navDigits(fund.nav);
  const fromInception = availableRanges(trendData(fund)).length > 0;
  return (
    <div className="page">
      <SubHead title="淨值紀錄" back={`/fund/${fund.code}`} backLabel={fund.name} state={back} />
      <section className="card-sec">
        <div className="card-head">
          <h2>每日淨值</h2>
          <span className="label-sm">共 {rows.length} 筆</span>
        </div>
        {rows.length ? (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">淨值日期</th>
                <th scope="col">淨值</th>
                <th scope="col">漲跌</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, shownCount).map((r) => (
                <tr key={r.date}>
                  <th scope="row">{r.date}</th>
                  <td className="strong">{navText(r.nav, fund.nav)}</td>
                  <td className={tone(r.diff, digits)}>{r.diff == null ? '—' : signed(r.diff, digits)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="body-text">目前還沒有資料。</p>
        )}
        {rows.length > shownCount && (
          <button type="button" className="btn btn-gray" onClick={() => setShownCount((n) => n + NAV_PAGE_SIZE)}>
            顯示更多（還有 {rows.length - shownCount} 筆）
          </button>
        )}
        <p className="label-sm">{fromInception ? `從成立日起的每日淨值（${fund.code}）。` : `從上線日起每天記錄 ${fund.code} 的淨值。`}</p>
      </section>
      <Disclaimer />
      <div className="spacer bottom-pad" />
    </div>
  );
}

function FundSettingsPage({ fund, me, busy, save, onAlerts }: Props) {
  const back = useBack();
  const state = subState(me, fund);
  const product = currentProduct(me, fund);
  const multi = fund.products.length > 1;
  return (
    <div className="page">
      <SubHead title={state === 'none' ? '到價提醒' : '所屬商品與提醒'} back={`/fund/${fund.code}`} backLabel={fund.name} state={back} />
      {state !== 'none' && multi && (
        <section className="card-sec">
          <div className="card-head-col">
            <h2>所屬商品</h2>
            <span className="label-sm">
              這檔同時在 {fund.products.length} 個商品裡。選一個，它就會排在「我的標的」的那一組底下。
            </span>
          </div>
          {me && state === 'single' ? (
            <div className="radio-list" role="radiogroup" aria-label="放在哪個商品底下">
              {fund.products.map((p, i) => (
                <label key={p} className="radio-row">
                  <input type="radio" name="place" checked={p === product} disabled={busy} onChange={() => save(withPlacement(me, fund, p))} />
                  {p}
                  {i === 0 && <span className="set-val">主要商品</span>}
                </label>
              ))}
            </div>
          ) : (
            <p className="body-text">這檔是整個「{product}」訂閱的一部分，會排在那個商品底下。</p>
          )}
        </section>
      )}
      {me ? (
        <AlertForm fund={fund} me={me} onAlerts={onAlerts} />
      ) : (
        <section className="card-sec">
          <p className="body-text">讀不到你的設定，請關掉頁面再從選單開啟一次。</p>
        </section>
      )}
      <Disclaimer />
      <div className="spacer bottom-pad" />
    </div>
  );
}

/** 到價提醒（LIFF-DESIGN §5.12）：高於／低於兩欄＋「儲存提醒」，註明不主動推播與重新觸發規則。 */
function AlertForm({ fund, me, onAlerts }: { fund: FundDetail; me: Me; onAlerts: Props['onAlerts'] }) {
  const { api } = useApp();
  const cur = alertSettingOf(me, fund);
  const [above, setAbove] = useState(cur.above?.toString() ?? '');
  const [below, setBelow] = useState(cur.below?.toString() ?? '');
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const s = parseAlertForm(above, below);
    if (typeof s === 'string') return setMsg({ text: s, ok: false });
    setSaving(true);
    setMsg(null);
    try {
      const r = await api.putAlert(fund.code, s);
      onAlerts(r.alerts);
      setMsg({ text: s.above == null && s.below == null ? '已取消這檔的提醒。' : '已儲存提醒。', ok: true });
    } catch (err) {
      setMsg({ text: `沒有存成功：${(err as Error).message}`, ok: false });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="card-sec" aria-label="到價提醒" onSubmit={submit} noValidate>
      <div className="card-head-col">
        <h2>到價提醒</h2>
        <span className="label-sm">
          {fund.nav ? `目前淨值 ${fund.nav}（${fund.date}）。` : ''}填一欄或兩欄，空白表示不提醒。
          {fund.group.length > 1 ? `${fund.group.join('、')} 是同一個淨值，設一次就好。` : ''}
        </span>
      </div>
      <div className="alert-form">
        <label className="alert-field">
          高於（含）
          <input inputMode="decimal" autoComplete="off" placeholder="例如 10.50" value={above} onChange={(e) => setAbove(e.target.value)} />
        </label>
        <label className="alert-field">
          低於（含）
          <input inputMode="decimal" autoComplete="off" placeholder="例如 9.50" value={below} onChange={(e) => setBelow(e.target.value)} />
        </label>
      </div>
      {msg && (
        <p className={msg.ok ? 'form-ok' : 'form-error'} role={msg.ok ? 'status' : 'alert'}>
          {msg.text}
        </p>
      )}
      <button type="submit" className="btn btn-primary" disabled={saving}>
        儲存提醒
      </button>
      <p className="label-sm">
        不會主動推播。每天淨值更新後檢查，到價時在你下次打「淨值」或打開「我的標的」時顯示。提醒過一次後，要等淨值回到門檻另一側，才會再提醒。
      </p>
    </form>
  );
}

function ShareRoute({ fund }: { fund: FundDetail }) {
  return <SharePage fund={fund} back={useBack()} />;
}
