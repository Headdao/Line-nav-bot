import { NavLink } from 'react-router-dom';
import { Icon, type IconName } from './Icon';

const TABS: { to: string; label: string; icon: IconName }[] = [
  { to: '/', label: '我的標的', icon: 'list' },
  { to: '/search', label: '搜尋訂閱', icon: 'search' },
  { to: '/focus', label: '聚焦標的', icon: 'tag' },
];

/** 底部分頁列（LIFF-DESIGN §5.10）。 */
export function TabBar() {
  return (
    <nav aria-label="頁面" className="tabbar">
      {TABS.map((t) => (
        <NavLink key={t.to} to={t.to} end className={({ isActive }) => `tab${isActive ? ' active' : ''}`}>
          <Icon name={t.icon} />
          {t.label}
        </NavLink>
      ))}
    </nav>
  );
}
