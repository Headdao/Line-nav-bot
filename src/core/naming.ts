import type { FundInfo, RawFund } from './types.js';

const CLOSED_MARK = '本投資標的於2023/7/1後不提供新契約連結';

const MANAGER_SHORT: Record<string, string> = {
  中國信託: '中信',
};

const SERIES_PREFIXES = ['法商法國巴黎人壽'];
// 長的放前面，避免「變額年金保險（乙型）」只被去掉一半。
const SERIES_SUFFIXES = ['變額年金保險（乙型）', '變額年金保險(乙型)', '變額年金保險', '變額萬能壽險'];

/** 保單全名 → 系列名稱，例如「法商法國巴黎人壽價值大師變額年金保險」→「價值大師」。「外幣」字樣保留。 */
export function seriesNameFromTitle(title: string): string {
  let s = title.trim();
  for (const p of SERIES_PREFIXES) if (s.startsWith(p)) s = s.slice(p.length);
  for (const x of SERIES_SUFFIXES) {
    if (s.endsWith(x)) {
      s = s.slice(0, -x.length);
      break;
    }
  }
  return s.trim();
}

/** 拆解官網標的全名。 */
export function parseFundName(raw: RawFund): FundInfo {
  const closed = raw.rawName.includes(CLOSED_MARK);
  // 去掉所有全形括號註記與結尾的 *
  const name = raw.rawName.replace(/（[^）]*）/g, '').replace(/\*+$/, '').trim();

  const mgrMatch = name.match(/\(委託(.+?)(?:投信|投顧)運用操作\)/);
  const managerFull = mgrMatch?.[1] ?? '';
  const manager = MANAGER_SHORT[managerFull] ?? managerFull;

  const [head, tail = ''] = name.split(/\(委託.+?運用操作\)-?/);
  const account = head.replace(/^法國巴黎人壽/, '').replace(/投資帳戶$/, '').trim();

  const vm = tail.match(/^(雙週撥現|月撥現|轉投入|累積)(N?)(.*)$/);
  const variant = vm ? vm[1] + vm[2] : tail;
  const suffix = vm ? vm[3].trim() : '';

  return { code: raw.code, currency: raw.currency, rawName: raw.rawName, manager, account, variant, suffix, closed };
}

/** 預設簡稱：「投信-帳戶名稱」＋尾碼，例如「摩根-豐收富利PLUS」。 */
export function defaultShortName(f: FundInfo): string {
  const base = f.manager ? `${f.manager}-${f.account}` : f.account;
  return base + f.suffix;
}

/** 同一組（可合併）的鍵：投信、帳戶、尾碼、幣別相同；累積型與 N 類型另成一組。 */
export function mergeKey(f: FundInfo): string {
  const cls = f.variant === '累積' ? '累積' : f.variant.endsWith('N') ? 'N' : 'dist';
  return [f.manager, f.account, f.suffix, f.currency, cls].join('|');
}
