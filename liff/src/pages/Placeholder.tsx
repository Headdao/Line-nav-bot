import { Link } from 'react-router-dom';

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
