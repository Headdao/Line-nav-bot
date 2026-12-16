/**
 * 管理指令「基準日 DMA118 每月第一個資產評價日」（SPEC §3.10）：PDF 讀不出規則時由比爾手動補，只有管理者能用。
 * 同組代號（月撥現／轉投入）一起設定；之後每月重掃 PDF 不覆寫。
 */
import { siblings } from '../core/report.js';
import { classifyRule, nextBaseDate, ruleLabel, type DistRuleKind } from '../core/dist-rule.js';
import type { BotData } from './commands.js';

export function parseBaseDateCommand(msg: string): { code: string; rule: string } | undefined {
  const m = /^基準日\s*(DMA\d{3})\s+(.+)$/i.exec(msg.trim());
  return m ? { code: m[1].toUpperCase(), rule: ruleLabel(m[2]) } : undefined;
}

export interface ManualRuleStore {
  setManualRule(codes: string[], rule: string, kind: DistRuleKind, checkedAt: string): Promise<void>;
}

export async function handleBaseDateCommand(
  cmd: { code: string; rule: string },
  data: BotData,
  store: ManualRuleStore,
  today: string,
): Promise<string> {
  if (!data.catalog.funds.has(cmd.code)) return `找不到 ${cmd.code}，請確認代號。`;
  const kind = classifyRule(cmd.rule);
  if (kind.kind === 'unknown')
    return `認不出「${cmd.rule}」。可用的寫法例如：每月第一個資產評價日、每月 16 日、每月 1 日、16 日、每月最後一個資產評價日、無。`;
  const codes = siblings(data.catalog, cmd.code);
  await store.setManualRule(codes, cmd.rule, kind, today);
  const next = nextBaseDate(kind, today);
  return `已設定 ${codes.join('/')} 撥回基準日：${cmd.rule}${next ? `（下一次 ${next.date}）` : ''}。之後重掃投資帳戶介紹 PDF 不會覆寫。`;
}
