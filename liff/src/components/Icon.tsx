/** 線條圖示（LIFF-DESIGN §1：不用 emoji，線寬 2–2.5、圓角端點）。 */
const PATHS = {
  list: (
    <>
      <path d="M8 6h13M8 12h13M8 18h13" />
      <circle cx="3.5" cy="6" r="1" />
      <circle cx="3.5" cy="12" r="1" />
      <circle cx="3.5" cy="18" r="1" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </>
  ),
  tag: (
    <>
      <path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z" />
      <circle cx="7.5" cy="7.5" r="1.5" />
    </>
  ),
  chevron: <path d="M9 6l6 6-6 6" />,
  trash: (
    <>
      <path d="M4 7h16" />
      <path d="M9 7V4.5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1V7" />
      <path d="M6 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5L18 7" />
      <path d="M10 11v6M14 11v6" />
    </>
  ),
  back: <path d="M15 6l-6 6 6 6" />,
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 22, color = 'currentColor', width = 2 }: { name: IconName; size?: number; color?: string; width?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" style={{ flex: 'none' }}>
      {PATHS[name]}
    </svg>
  );
}

export const Chevron = () => <Icon name="chevron" size={14} color="#AEAEB2" width={2.5} />;

/** 編輯模式的紅色減號鈕 */
export const MinusCircle = () => (
  <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24">
    <circle cx="12" cy="12" r="11" fill="#FF3B30" />
    <path d="M7 12h10" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" />
  </svg>
);
