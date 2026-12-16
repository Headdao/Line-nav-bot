import { Link } from 'react-router-dom';
import { Icon } from './Icon';

/** 子頁頁首：藍色返回鍵加大標題。 */
export function SubHead({ title, back = '/', backLabel = '我的標的' }: { title: string; back?: string; backLabel?: string }) {
  return (
    <header className="subhead">
      <Link to={back} className="back">
        <Icon name="back" size={20} width={2.5} />
        {backLabel}
      </Link>
      <h1>{title}</h1>
    </header>
  );
}
