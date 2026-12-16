import { Link } from 'react-router-dom';
import { TabBar } from '../components/TabBar';

/**
 * 還沒做好的頁面先放佔位，避免從 Rich Menu 或分頁列進來時 404：
 * /search（PR 7）、/focus（PR 12）、/fund/:code（PR 6）。
 */
export function Placeholder({ title, tabs = true }: { title: string; tabs?: boolean }) {
  return (
    <div className="page">
      <div className="center">
        <h1>{title}</h1>
        <p style={{ margin: 0 }}>這一頁準備中。</p>
        {!tabs && <Link to="/">回到我的標的</Link>}
      </div>
      {tabs && <TabBar />}
    </div>
  );
}

export function NotFound() {
  return (
    <div className="page">
      <div className="center">
        <h1>找不到這一頁</h1>
        <Link to="/">回到我的標的</Link>
      </div>
    </div>
  );
}
