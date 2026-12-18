import { useEffect, useRef } from 'react';
import type { Me } from '../lib/types';

/**
 * iOS 式底部確認（LIFF-DESIGN §5.11b）：說明一行、紅字確認鈕、另一張卡「保留」。
 * 點背景或按 Esc 等同「保留」。不用瀏覽器的 confirm（LINE 內建瀏覽器會顯示網址，看起來像警告）。
 */
export function ConfirmSheet({
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    keep.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="sheet-backdrop" onClick={onCancel}>
      <div className="sheet" role="alertdialog" aria-modal="true" aria-labelledby="sheet-title" aria-describedby="sheet-msg" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-card">
          <p id="sheet-title" className="sheet-title">
            {title}
          </p>
          <p id="sheet-msg" className="sheet-msg">
            {message}
          </p>
          <button type="button" className="sheet-btn danger" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
        <div className="sheet-card">
          <button type="button" ref={keep} className="sheet-btn keep" onClick={onCancel}>
            保留
          </button>
        </div>
      </div>
    </div>
  );
}

/** 取消整個商品的確認文字（我的標的、搜尋、單檔頁共用）；檔數以我的標的裡那一組為準 */
export function wholeCancelText(me: Me, product: string) {
  const g = me.groups.find((x) => x.whole && x.name === product);
  const count = g?.rows.length ?? 0;
  const excluded = g?.excluded?.length ?? 0;
  return {
    title: `取消訂閱整個「${product}」？`,
    message:
      `${count ? `這個商品的 ${count} 檔都會從我的標的拿掉，` : ''}之後新上架的標的也不會再自動加入。` +
      (excluded ? `已移除的 ${excluded} 檔清單也會清空。` : ''),
    confirmLabel: '取消訂閱整個商品',
  };
}
