import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Chevron, Icon } from '../components/Icon';
import { TabBar } from '../components/TabBar';
import { Disclaimer, useApp } from '../lib/context';
import { formatCodes } from '../lib/format';
import { productFunds, rowState, searchFunds, toggleFund, toggleProduct, type RowState } from '../lib/search';
import type { FundList, FundSummary, Me, ProductInfo, Subs } from '../lib/types';

/** 結果太多時只列前面這些，請使用者再縮小範圍 */
const MAX_RESULTS = 60;

export interface BackState {
  from: string;
  label: string;
}

const Check = () => (
  <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#248A3D" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 12l5 5 9-10" />
  </svg>
);

/**
 * 搜尋訂閱（SPEC §3.3、LIFF-DESIGN §5.9）。
 * - ?q= 依名稱、代號、投信、商品搜尋，每列有訂閱鈕；同組代號（月撥現／轉投入）訂閱一次就是整組，跟文字指令一致。
 * - ?p= 瀏覽一個商品的全部帳戶。
 * - 「依商品訂閱」：完整列出的商品可整個訂閱，之後新增的帳戶會自動加入。
 * 查詢字串放在網址，從單檔頁返回時結果還在。
 */
export function Search() {
  const { api } = useApp();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const p = params.get('p') ?? '';
  const [data, setData] = useState<FundList | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.funds().then(setData, (e: Error) => setError(e.message));
    api.me().then(setMe, () => {});
  }, [api]);

  async function save(next: Subs) {
    setBusy(true);
    setError(null);
    try {
      setMe(await api.putSubs(next));
    } catch (e) {
      setError(`沒有存成功：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  const results = useMemo(() => (data && q ? searchFunds(data, q) : []), [data, q]);
  const product = data?.series.find((s) => s.name === p) ?? null;
  const back: BackState = { from: location.pathname + location.search, label: '搜尋訂閱' };

  const setQuery = (v: string) => setParams(v ? { q: v } : {}, { replace: true });

  return (
    <div className="page">
      <header className="hero search-hero">
        <p className="hero-kicker">搜尋訂閱</p>
        <h1 className="hero-title">
          找到你想
          <br />
          追的帳戶。
        </h1>
        <label className="search-box">
          <Icon name="search" size={18} color="#A1A1A6" />
          <input type="search" aria-label="搜尋帳戶或商品" placeholder="名稱、代號或投信" value={q} onChange={(e) => setQuery(e.target.value)} enterKeyHint="search" />
        </label>
        <p className="hero-hint">可輸入名稱、代號（DMA112）或投信。</p>
      </header>

      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {!data && !error && (
        <p className="center" aria-busy="true">
          載入中…
        </p>
      )}

      {data && product && (
        <section className="group" aria-label={product.name}>
          <Link to="/search" replace className="back">
            <Icon name="back" size={20} width={2.5} />
            全部商品
          </Link>
          <div className="group-head">
            <h2>{product.name}</h2>
            <span>{productFunds(data, product).length} 個帳戶</span>
          </div>
          {product.complete && me && (
            <ProductButton me={me} product={product} busy={busy} save={save} wide />
          )}
          <FundRows list={productFunds(data, product)} data={data} me={me} busy={busy} save={save} back={back} />
        </section>
      )}

      {data && !product && q && (
        <section className="group" aria-label="搜尋結果">
          <div className="group-head">
            <h2>「{q.trim()}」的結果</h2>
            <span>{results.length} 檔</span>
          </div>
          {results.length ? (
            <>
              <FundRows list={results.slice(0, MAX_RESULTS)} data={data} me={me} busy={busy} save={save} back={back} />
              {results.length > MAX_RESULTS && <p className="label-sm pad">只列前 {MAX_RESULTS} 檔，請輸入更完整的名稱。</p>}
            </>
          ) : (
            <div className="empty">找不到符合的帳戶。可以試試投信名稱，或直接輸入代號。</div>
          )}
        </section>
      )}

      {data && !product && (
        <section className="group" aria-label="依商品訂閱">
          <div className="group-head col">
            <h2>依商品訂閱</h2>
            <span>整個商品訂閱後，之後新增的帳戶會自動加入。點商品名可看裡面的帳戶。</span>
          </div>
          <div className="card">
            {data.series.map((s) => (
              <div key={s.name} className="row">
                <Link to={`/search?p=${encodeURIComponent(s.name)}`} className="row-link">
                  <div className="row-main">
                    <span className="row-name">{s.name}</span>
                    <span className="row-sub">
                      {productFunds(data, s).length} 個帳戶{s.complete ? '' : '・逐檔訂閱'}
                    </span>
                  </div>
                  {!(s.complete && me) && <Chevron />}
                </Link>
                {s.complete && me && <ProductButton me={me} product={s} busy={busy} save={save} />}
              </div>
            ))}
          </div>
        </section>
      )}

      <Link to="/focus" className="cell-link">
        不知道選哪檔？看聚焦標的
        <Chevron />
      </Link>
      <Disclaimer />
      <div className="spacer" />
      <TabBar />
    </div>
  );
}

function ProductButton({ me, product, busy, save, wide }: { me: Me; product: ProductInfo; busy: boolean; save: (s: Subs) => void; wide?: boolean }) {
  const on = me.series.includes(product.name);
  return (
    <button
      type="button"
      className={`sub-btn${on ? ' on' : ''}${wide ? ' wide' : ''}`}
      disabled={busy}
      aria-pressed={on}
      aria-label={on ? `已訂閱整個${product.name}，按一下取消` : `訂閱整個${product.name}`}
      onClick={() => save(toggleProduct(me, product.name, !on))}
    >
      {on ? (
        <>
          <Check />
          已訂閱
        </>
      ) : wide ? (
        '訂閱整個商品'
      ) : (
        '訂閱全部'
      )}
    </button>
  );
}

function FundRows({
  list,
  data,
  me,
  busy,
  save,
  back,
}: {
  list: FundSummary[];
  data: FundList;
  me: Me | null;
  busy: boolean;
  save: (s: Subs) => void;
  back: BackState;
}) {
  return (
    <div className="card">
      {list.map((f) => {
        const state: RowState = rowState(me, f, data.series);
        return (
          <div key={f.code} className="row">
            <Link to={`/fund/${f.code}`} state={back} className="row-link">
              <div className="row-main">
                <span className="row-name">{f.name}</span>
                <span className="row-sub">
                  {formatCodes(f.group)}｜{f.primarySeries}
                  {f.closed ? '・不提供新契約' : ''}
                </span>
              </div>
              <b className="row-nav-sm">{f.nav ?? '—'}</b>
            </Link>
            {me &&
              (state === 'whole' ? (
                <span className="sub-btn on static" aria-label={`${f.name} 已因整個商品訂閱`}>
                  <Check />
                  已訂閱
                </span>
              ) : (
                <button
                  type="button"
                  className={`sub-btn${state === 'single' ? ' on' : ''}`}
                  disabled={busy}
                  aria-pressed={state === 'single'}
                  aria-label={state === 'single' ? `已訂閱 ${f.name}，按一下取消` : `訂閱 ${f.name}`}
                  onClick={() => save(toggleFund(me, f, state !== 'single'))}
                >
                  {state === 'single' ? (
                    <>
                      <Check />
                      已訂閱
                    </>
                  ) : (
                    '訂閱'
                  )}
                </button>
              ))}
          </div>
        );
      })}
    </div>
  );
}
