import { useEffect, useRef, useState } from 'react';
import { SubHead } from '../components/SubHead';
import { useApp } from '../lib/context';
import type { CardOptions, CardResult, FundDetail } from '../lib/types';

/**
 * 分享圖卡（計畫 PR 9、LIFF-DESIGN §5.14）。
 * 圖卡由後端產生 1080×1350 PNG（加一年績效圖時加長到 1080×1620）；預覽就是要傳出去的那張圖。
 * 「傳給 LINE 好友」一次送兩則：圖卡、公版警語（不能關閉）。儲存圖片時沒有警語，所以旁邊放「複製警語」。
 */
export function SharePage({ fund, back }: { fund: FundDetail; back: unknown }) {
  const { api, config, platform } = useApp();
  const [opts, setOpts] = useState<CardOptions>({ dist: true, perf: true, trend: false });
  const [card, setCard] = useState<CardResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const req = useRef(0);

  useEffect(() => {
    const id = ++req.current;
    setError(null);
    setLoading(true);
    api
      .card(fund.code, opts)
      .then(
        (c) => id === req.current && setCard(c),
        (e: Error) => id === req.current && setError(e.message),
      )
      .finally(() => id === req.current && setLoading(false));
  }, [api, fund.code, opts]);

  const disclaimer = config?.disclaimers.share ?? '';
  const canShare = platform.canShare();
  // 產圖中或失敗時不能送出／儲存，避免送出切換前的舊圖
  const ready = !!card && !loading && !error;

  useEffect(() => {
    if (!saving) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setSaving(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saving]);

  async function send() {
    if (!ready || !card || !disclaimer) return;
    setSending(true);
    setStatus(null);
    try {
      const r = await platform.share([
        { type: 'image', originalContentUrl: card.url, previewImageUrl: card.url },
        { type: 'text', text: disclaimer },
      ]);
      // 統計失敗不影響使用者
      if (r === 'sent') api.shareSent().catch(() => {});
      setStatus(r === 'sent' ? { text: '已傳送圖卡和警語。', ok: true } : null);
    } catch (e) {
      setStatus({ text: `沒有傳送成功：${(e as Error).message}`, ok: false });
    } finally {
      setSending(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(disclaimer);
      setStatus({ text: '已複製警語，轉傳圖片時請一起貼上。', ok: true });
    } catch {
      setStatus({ text: '這個瀏覽器不能自動複製，請長按警語文字選取複製。', ok: false });
    }
  }

  // 績效圖上的數字就是一年報酬：打開圖會一起打開一年報酬，關掉一年報酬也會關掉圖
  const change = (k: keyof CardOptions, on: boolean) =>
    setOpts({ ...opts, [k]: on, ...(k === 'trend' && on ? { perf: true } : {}), ...(k === 'perf' && !on ? { trend: false } : {}) });

  const toggle = (k: keyof CardOptions, label: string, available: boolean | undefined, none = '還沒有資料') => (
    <label className={`switch-row${available === false ? ' off' : ''}`}>
      <span>
        {label}
        {available === false && <small>{none}</small>}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="switch"
        checked={opts[k] && available !== false}
        disabled={available === false}
        onChange={(e) => change(k, e.target.checked)}
      />
    </label>
  );

  return (
    <div className="page">
      <SubHead title="分享圖卡" back={`/fund/${fund.code}`} backLabel={fund.name} state={back} />

      <figure
        className="card-preview"
        style={card ? { aspectRatio: `${card.width} / ${card.height}` } : undefined}
        aria-label={`分享圖卡預覽（實際輸出 ${card?.width ?? 1080}×${card?.height ?? 1350}）`}
        aria-busy={loading}
      >
        {card && !error && (
          <img className={loading ? 'stale' : undefined} src={card.url} alt={`${fund.name} 分享圖卡`} width={card.width} height={card.height} />
        )}
        {!card && loading && <span className="card-preview-msg">產生圖卡中…</span>}
        {error && (
          <span className="card-preview-msg" role="alert">
            {error}
          </span>
        )}
      </figure>

      <section className="card switches" aria-label="圖卡內容">
        {toggle('dist', '顯示當次撥回', card?.available.dist)}
        {toggle('perf', '顯示一年報酬', card?.available.perf)}
        {toggle('trend', '加上一年績效圖', card ? !!card.available.trend : undefined, '未滿一年或資料不足')}
      </section>

      <section className="share-note">
        <span className="label-sm">傳送時會一起送出這則警語訊息（不能關閉）</span>
        <div className="bubble">{disclaimer}</div>
      </section>

      {status && (
        <p className={`status${status.ok ? '' : ' bad'}`} role="status">
          {status.text}
        </p>
      )}

      <div className="buttons two">
        <button type="button" className="btn btn-primary" disabled={!ready || !canShare || sending || !disclaimer} onClick={send}>
          {canShare ? '傳給 LINE 好友' : '請更新 LINE 後再分享'}
        </button>
        <button type="button" className="btn btn-gray" disabled={!ready} onClick={() => setSaving(true)}>
          儲存圖片
        </button>
      </div>
      <button type="button" className="link-btn" disabled={!disclaimer} onClick={copy}>
        複製警語
      </button>
      <div className="spacer bottom-pad" />

      {saving && card && (
        <div className="viewer" role="dialog" aria-modal="true" aria-label="儲存圖片" onClick={(e) => e.target === e.currentTarget && setSaving(false)}>
          <img src={card.url} alt={`${fund.name} 分享圖卡`} />
          <p>長按圖片即可儲存。轉傳時記得附上警語。</p>
          <div className="viewer-buttons">
            <button type="button" className="btn btn-gray" onClick={() => platform.openExternal(card.url)}>
              用外部瀏覽器開啟
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setSaving(false)}>
              完成
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
