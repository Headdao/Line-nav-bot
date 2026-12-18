import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Chevron, MinusCircle } from '../components/Icon';
import { ConfirmSheet, wholeCancelText } from '../components/ConfirmSheet';
import { SwipeRow } from '../components/SwipeRow';
import { TabBar } from '../components/TabBar';
import { Disclaimer, useApp } from '../lib/context';
import { formatCodes, headlineDate } from '../lib/format';
import { addBack, baseSubs, clearExcluded, removeGroup } from '../lib/subs';
import type { Me, MyGroup, MyRow, Subs } from '../lib/types';

/** 我的標的（LIFF-DESIGN §5.1、§5.2、§5.11）：依商品分組，編輯模式可移除單檔或取消整個商品。 */
export function Mine() {
  const { api } = useApp();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  // 左滑打開的那一列（同時只開一列）
  const [swiped, setSwiped] = useState<string | null>(null);
  // 取消整個商品前的確認（一次拿掉幾十檔，加上已移除清單也會清空）
  const [confirmWhole, setConfirmWhole] = useState<string | null>(null);

  useEffect(() => {
    api.me().then(setMe, (e: Error) => setError(e.message));
  }, [api]);

  async function save(next: Subs) {
    setBusy(true);
    setError(null);
    try {
      const updated = await api.putSubs(next);
      setMe(updated);
      // 刪光了就離開編輯模式，不然「完成」消失、分頁列也回不來
      if (!updated.groups.length) setEditing(false);
    } catch (e) {
      setError(`沒有存成功：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  // 到價提醒：按「知道了」才清除（讀取本身不清除，網路重試時不會漏看）
  async function dismissHits() {
    if (!me?.hits.length) return;
    const ids = me.hits.map((h) => h.id);
    setBusy(true);
    setError(null);
    try {
      await api.clearHits(ids);
      setMe((m) => m && { ...m, hits: m.hits.filter((h) => !ids.includes(h.id)) });
    } catch (e) {
      setError(`沒有清除成功：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  // 整個商品的列：只從這個商品移除（記進移除清單，商品照樣訂閱）；單檔的列：取消訂閱
  const removeRow = (g: MyGroup, row: MyRow) => me && save(removeGroup(baseSubs(me), row.codes, g.whole ? [g.name] : []));
  const addBackRow = (g: MyGroup, codes: string[]) => me && save(addBack(baseSubs(me), codes, g.name));
  const removeWhole = (name: string) => {
    if (!me) return;
    const b = clearExcluded(baseSubs(me), name);
    return save({ ...b, series: b.series.filter((s) => s !== name) });
  };

  const rows = me?.groups.reduce((n, g) => n + g.rows.length, 0) ?? 0;
  const date = me ? headlineDate(me.groups) : null;

  return (
    <div className="page">
      <header className="hero">
        {me && me.groups.length > 0 && (
          <button
            type="button"
            className={`hero-action${editing ? ' done' : ''}`}
            onClick={() => {
              setSwiped(null);
              setEditing(!editing);
            }}
          >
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

      {me && me.hits.length > 0 && !editing && (
        <section className="alert-card" aria-label="到價提醒">
          <h2>到價提醒</h2>
          {me.hits.map((h) => (
            <p key={h.id}>
              <Link to={`/fund/${h.code}`}>{h.text}</Link>
            </p>
          ))}
          <button type="button" className="btn btn-soft" disabled={busy} onClick={dismissHits}>
            知道了
          </button>
        </section>
      )}

      {me && me.groups.length === 0 && (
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
          {g.rows.length > 0 && (
            <div className="card">
              {g.rows.map((r) => {
                const key = `${g.name}|${r.codes.join(',')}`;
                const link = (
                  <Link
                    to={`/fund/${r.codes[0]}`}
                    className="row-link"
                    aria-disabled={editing || undefined}
                    tabIndex={editing ? -1 : undefined}
                    onClick={(e) => editing && e.preventDefault()}
                  >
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
                    {!editing && <Chevron />}
                  </Link>
                );
                // 平常可左滑移除（整個商品內的標的與單檔都一樣，比爾 2026/12/18）；編輯模式用左邊的減號
                if (!editing && r.removable) {
                  return (
                    <SwipeRow
                      key={key}
                      label={r.name}
                      open={swiped === key}
                      disabled={busy}
                      onStart={() => swiped && swiped !== key && setSwiped(null)}
                      onOpenChange={(o) => setSwiped(o ? key : null)}
                      onRemove={() => removeRow(g, r)}
                    >
                      {link}
                    </SwipeRow>
                  );
                }
                return (
                  <div key={key} className="row">
                    {editing && r.removable && (
                      <button type="button" className="row-remove" aria-label={`移除 ${r.name}`} disabled={busy} onClick={() => removeRow(g, r)}>
                        <MinusCircle />
                      </button>
                    )}
                    {/* 編輯時不跳頁，避免要按減號卻誤觸進單檔頁 */}
                    {link}
                  </div>
                );
              })}
            </div>
          )}
          {g.excluded && g.excluded.length > 0 && (
            <div className="excluded" aria-label={`${g.name} 已移除的標的`}>
              <span className="excluded-head">已移除：{g.excluded.map((x) => x.name).join('、')}</span>
              {g.excluded.map((x) => (
                <button key={x.codes.join(',')} type="button" className="excluded-add" disabled={busy} aria-label={`加回 ${x.name}`} onClick={() => addBackRow(g, x.codes)}>
                  加回 {x.name}
                </button>
              ))}
            </div>
          )}
          {editing && g.whole && (
            <button type="button" className="link-danger" disabled={busy} onClick={() => setConfirmWhole(g.name)}>
              取消訂閱整個商品
            </button>
          )}
        </section>
      ))}

      {me && confirmWhole && (
        <ConfirmSheet
          {...wholeCancelText(me, confirmWhole)}
          onConfirm={() => {
            const name = confirmWhole;
            setConfirmWhole(null);
            removeWhole(name);
          }}
          onCancel={() => setConfirmWhole(null)}
        />
      )}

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
