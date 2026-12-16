import { Link } from 'react-router-dom';
import { Icon } from './Icon';

/** 子頁頁首：藍色返回鍵加大標題。 */
export function SubHead({ title, back = '/', backLabel = '我的標的', state }: { title: string; back?: string; backLabel?: string; state?: unknown }) {
  return (
    <header className="subhead">
      <Link to={back} state={state} className="back">
        <Icon name="back" size={20} width={2.5} />
        {backLabel}
      </Link>
      <h1>{title}</h1>
    </header>
  );
}
