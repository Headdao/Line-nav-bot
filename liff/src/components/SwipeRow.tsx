import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

/** 左滑露出的垃圾桶鈕寬度。 */
export const SWIPE_ACTION_WIDTH = 88;
/** 移動超過這個距離才判斷是左右滑還是上下捲。 */
const SLOP = 8;

type Gesture = { id: number; x: number; y: number; base: number; dir: 'h' | 'v' | null };

/**
 * 可左滑移除的列（LIFF-DESIGN §5.11）：左滑露出紅色垃圾桶，再按一次才移除；
 * 打開時點列本身只會收回，不會跳頁。上下捲動交給瀏覽器（touch-action: pan-y）。
 * 同一時間只開一列：open 由上層管理。
 */
export function SwipeRow({
  label,
  open,
  disabled,
  onOpenChange,
  onStart,
  onRemove,
  children,
}: {
  /** 給螢幕閱讀器的標的名稱，「移除」鈕念成「移除 {label}」。 */
  label: string;
  open: boolean;
  disabled?: boolean;
  onOpenChange: (open: boolean) => void;
  /** 手指放上這一列時呼叫：上層用來收回別列。 */
  onStart?: () => void;
  onRemove: () => void;
  children: ReactNode;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const g = useRef<Gesture | null>(null);
  // 剛滑過的這一下不算點擊，不然放開手指會順便跳進單檔頁
  const swallowClick = useRef(false);

  useEffect(() => {
    if (disabled) g.current = null;
  }, [disabled]);

  const offset = drag ?? (open ? -SWIPE_ACTION_WIDTH : 0);
  // 收著時把紅鈕整個藏起來（不然圓角邊緣會透出一點紅）；收回的動畫跑完才藏
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (offset) {
      setShown(true);
      return;
    }
    const t = setTimeout(() => setShown(false), 250);
    return () => clearTimeout(t);
  }, [offset]);

  const end = () => {
    const gesture = g.current;
    g.current = null;
    if (!gesture || gesture.dir !== 'h' || drag == null) {
      setDrag(null);
      return;
    }
    swallowClick.current = true;
    onOpenChange(drag < -SWIPE_ACTION_WIDTH / 2);
    setDrag(null);
  };

  return (
    <div className="row swipe">
      <button
        type="button"
        className={`swipe-action${offset || shown ? '' : ' hidden'}`}
        aria-label={`移除 ${label}`}
        aria-hidden={!open || undefined}
        tabIndex={open ? undefined : -1}
        disabled={disabled}
        onClick={() => {
          onOpenChange(false);
          onRemove();
        }}
      >
        <Icon name="trash" size={24} color="#FFFFFF" />
      </button>
      <div
        className={`swipe-track${drag == null ? ' settle' : ''}`}
        style={{ transform: offset ? `translateX(${offset}px)` : undefined }}
        onPointerDown={(e) => {
          if (disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
          swallowClick.current = false;
          onStart?.();
          g.current = { id: e.pointerId, x: e.clientX, y: e.clientY, base: open ? -SWIPE_ACTION_WIDTH : 0, dir: null };
        }}
        onPointerMove={(e) => {
          const gesture = g.current;
          if (!gesture || gesture.id !== e.pointerId) return;
          const dx = e.clientX - gesture.x;
          const dy = e.clientY - gesture.y;
          if (!gesture.dir) {
            if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
            gesture.dir = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
            if (gesture.dir === 'v') {
              g.current = null;
              return;
            }
            try {
              e.currentTarget.setPointerCapture?.(e.pointerId);
            } catch {
              // 指標已經不在（或不是真的觸控）時會丟錯；沒抓到也只是手指滑出列外時手勢斷掉
            }
          }
          // 最多拉到鈕寬再多一點點，往右不超過原位
          setDrag(Math.min(0, Math.max(-SWIPE_ACTION_WIDTH * 1.25, gesture.base + dx)));
        }}
        // 滑鼠拖連結會變成瀏覽器的拖放，手勢就斷了（電腦版 LINE）
        onDragStart={(e) => e.preventDefault()}
        onPointerUp={(e) => g.current?.id === e.pointerId && end()}
        onPointerCancel={(e) => {
          if (g.current?.id !== e.pointerId) return; // 第二指不打斷手勢
          g.current = null;
          setDrag(null);
        }}
        onClickCapture={(e) => {
          // 滑完放手後瀏覽器會補一個 click：只吞掉，不能當成「點列收回」，不然剛滑開就又關上
          if (swallowClick.current) {
            e.preventDefault();
            e.stopPropagation();
            swallowClick.current = false;
          } else if (open) {
            e.preventDefault();
            e.stopPropagation();
            onOpenChange(false);
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
