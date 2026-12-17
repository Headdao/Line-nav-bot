/**
 * 聚焦標的的類全委標示（計畫 PR 12）：讀取時才組，比爾改了覆寫或規則表，下一次開頁就生效，不必重跑排程。
 */
import { accountCodes, type StoredMonthly } from '../core/monthly.js';
import { buildLabel, parseOverride, type FundLabel } from '../core/label.js';
import type { FundProfile } from '../core/profile.js';
import type { Catalog } from '../core/report.js';

export interface FocusStore {
  getFocus(): Promise<string[]>;
  getMonthly(accounts: string[]): Promise<Record<string, StoredMonthly>>;
  /** labelOverrides/{帳戶} 原始資料 */
  getOverrides(accounts: string[]): Promise<Record<string, unknown>>;
  getProfiles(codes: string[]): Promise<Record<string, FundProfile>>;
}

/** 聚焦清單（已下架的略過，同一帳戶列兩次只留第一個） */
export async function focusAccounts(store: Pick<FocusStore, 'getFocus'>, catalog: Catalog): Promise<string[]> {
  const out: string[] = [];
  for (const c of await store.getFocus()) {
    if (!catalog.funds.has(c) || out.some((f) => accountCodes(catalog, f).includes(c))) continue;
    out.push(c);
  }
  return out;
}

async function labelsFor(store: FocusStore, catalog: Catalog, accounts: string[]): Promise<FundLabel[]> {
  const [monthly, overrides] = await Promise.all([store.getMonthly(accounts), store.getOverrides(accounts)]);
  const ready = accounts.filter((a) => monthly[a]);
  // 帳戶的代號以目錄為準（月報存檔後才上架的級別也算進來）
  const codesOf = (a: string) => accountCodes(catalog, a);
  const profiles = await store.getProfiles([...new Set(ready.flatMap(codesOf))]);
  return ready.map((a) =>
    buildLabel({ catalog, monthly: { ...monthly[a], codes: codesOf(a) }, profiles, override: parseOverride(overrides[a]) }),
  );
}

/** 全部聚焦帳戶的標示，依清單順序；還沒有月報的帳戶不列 */
export async function focusLabels(store: FocusStore, catalog: Catalog): Promise<FundLabel[]> {
  return labelsFor(store, catalog, await focusAccounts(store, catalog));
}

/** 某代號所屬聚焦帳戶的標示；不是聚焦帳戶或還沒有月報時 undefined */
export async function focusLabelOf(store: FocusStore, catalog: Catalog, code: string): Promise<FundLabel | undefined> {
  const account = (await focusAccounts(store, catalog)).find((a) => accountCodes(catalog, a).includes(code));
  if (!account) return undefined;
  return (await labelsFor(store, catalog, [account]))[0];
}
