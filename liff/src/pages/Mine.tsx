import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Chevron, MinusCircle } from '../components/Icon';
import { TabBar } from '../components/TabBar';
import { Disclaimer, useApp } from '../lib/context';
import { formatCodes, headlineDate } from '../lib/format';
import type { Me, MyRow } from '../lib/types';

/** 我的標的（LIFF-DESIGN §5.1、§5.2、§5.11）：依商品分組，編輯模式可移除單檔或取消整個商品。 */
export function Mine() {
  const { api } = useApp();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.me().then(setMe, (e: Error) => setError(e.message));
  }, [api]);

  async function save(next: Pick<Me, 'codes' | 'series' | 'placement'>) {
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

  const removeRow = (row: MyRow) =>
    me && save({ codes: me.codes.filter((c) => !row.codes.includes(c)), series: me.series, placement: me.placement });
  const removeWhole = (name: string) => me && save({ codes: me.codes, series: me.series.filter((s) => s !== name), placement: me.placement });

  const rows = me?.groups.reduce((n, g) => n + g.rows.length, 0) ?? 0;
  const date = me ? headlineDate(me.groups) : null;

  return (
    <div className="page">
      <header className="hero">
        {me && rows > 0 && (
          <button type="button" className={`hero-action${editing ? ' done' : ''}`} onClick={() => setEditing(!editing)}>
            {editing ? '完成' : '編輯'}
          </button>
        )}
        <p className="hero-kicker">我的標的</p>
        <h1 className="hero-title">
          今天的淨值，
          <br />
          都在這裡。
        </h1>
        <div className="hero-stats">
          <div className="hero-stat">
            <b>{me ? rows : '—'}</b>
            <span>訂閱檔數</span>
          </div>
          {date && (
            <div className="hero-stat">
              <b style={{ color: 'var(--accent-dark)' }}>{date.md}</b>
              <span>淨值日期 {date.year}</span>
            </div>
          )}
        </div>
      </header>

      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}

      {me && rows === 0 && (
        <div className="empty">
          還沒有訂閱任何標的。
          <br />
          到 <Link to="/search">搜尋訂閱</Link> 找帳戶，或一次訂閱整個商品。
        </div>
      )}

      {me?.groups.map((g) => (
        <section key={g.name} className="group" aria-label={g.name}>
          <div className="group-head">
            <h2>{g.name}</h2>
            <span>{g.whole ? '整個商品' : '單檔'}</span>
          </div>
          <div className="card">
            {g.rows.map((r) => (
              <div key={r.codes.join(',')} className="row">
                {editing && r.removable && (
                  <button type="button" className="row-remove" aria-label={`移除 ${r.name}`} disabled={busy} onClick={() => removeRow(r)}>
                    <MinusCircle />
                  </button>
                )}
                <Link to={`/fund/${r.codes[0]}`} className="row-link">
                  <div className="row-main">
                    <span className="row-name">{r.name}</span>
                    <span className="row-sub">
                      {formatCodes(r.codes)}
                      {r.closed ? '・不提供新契約' : ''}
                    </span>
                  </div>
                  <div className="row-nav">
                    <b>{r.nav}</b>
                    {date && r.date !== date.raw && <span className="row-sub">{r.date.slice(5)}</span>}
                  </div>
                  <Chevron />
                </Link>
              </div>
            ))}
          </div>
          {editing && g.whole && (
            <button type="button" className="link-danger" disabled={busy} onClick={() => removeWhole(g.name)}>
              取消訂閱整個商品
            </button>
          )}
        </section>
      ))}

      <Link to="/help" className="cell-link">
        使用說明
        <Chevron />
      </Link>
      <Disclaimer />
      <div className="spacer" />
      {!editing && <TabBar />}
    </div>
  );
}
